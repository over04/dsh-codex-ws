import { createHash, randomUUID } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { record, type Fields } from '../shared/contracts.ts'
import { WS_RESPONSES_LITE_METADATA_KEY } from './lite.ts'
import type { CreateBody } from './wire.ts'

export const turnStateHeader = 'x-codex-turn-state'
export interface TurnRoute { key?: string; id: string; state?: string }
export interface SessionRoute { turn?: TurnRoute; checkpoint?: string; window?: number; contextWindowId?: string }

// The native adapter already uses the raw DSH session ID. Give Codex its own stable
// upstream namespace, even when both adapters point at the same gateway.
export function promptCacheKey(sessionId?: string, purpose?: string, provider?: string) {
  if (!sessionId) return
  const identity = JSON.stringify(['dsh-codex-ws/v1', provider, sessionId, purpose])
  return 'cws_' + createHash('sha256').update(identity).digest('base64url')
}

// Fallback for non-agent callers. The host supplies openTurnStartSeq for live turns.
export function turnKey(messages: readonly GenerateOptions['messages'][number][]) {
  for (let i = messages.length - 1; i >= 0; --i) {
    const message = messages[i]
    if (message.role !== 'user') continue
    if (!('source' in message)) return
    if (message.source?.kind === 'user') return message.id
  }
}

export function routeFor(session: SessionRoute, key: string | undefined, body: CreateBody, window?: number) {
  // A mid-turn checkpoint replaces the input window, not the turn. Keep the
  // original sampling route even though the next frame must send a full input.
  const previousWindow = session.window ?? 0
  if (window !== undefined) {
    session.window = window
    session.checkpoint = undefined
  } else {
    const checkpoint = [...body.input].reverse().find(item => item.type === 'compaction')?.encrypted_content
    if (typeof checkpoint === 'string') {
      const digest = createHash('sha256').update(checkpoint).digest('hex')
      if (session.checkpoint !== digest) {
        session.checkpoint = digest
        session.window = (session.window ?? 0) + 1
      }
    }
  }
  if (!session.contextWindowId || (session.window ?? 0) !== previousWindow) {
    session.contextWindowId = randomUUID()
  }
  if (key && session.turn?.key === key) return session.turn
  const turn = { id: randomUUID(), key }
  session.turn = key ? turn : undefined
  return turn
}

export function rememberRoute(turn: TurnRoute | undefined, value: unknown) {
  if (turn && !turn.state && typeof value === 'string' && /^[\x20-\x7e]{1,8192}$/.test(value)) turn.state = value
}

export function captureMetadata(turn: TurnRoute | undefined, headers: unknown) {
  for (const [name, value] of Object.entries(record(headers))) {
    if (name.toLowerCase() === turnStateHeader) rememberRoute(turn, value)
  }
}

// Project routing from a single logical turn onto handshake/HTTP headers and WS frames.
export type CompactionKind = 'standalone_turn' | 'pre_turn' | 'mid_turn' | 'post_turn' | 'model_downshift'
export function turnMetadata(body: CreateBody, turn: TurnRoute, thread: string, window: number, phase?: CompactionKind, contextWindowId?: string) {
  const warm = body.generate === false
  const ids = { session_id: thread, thread_id: thread, turn_id: turn.id, ...(warm ? {} : { root_turn_id: turn.id }) }
  const windowId = thread + ':' + window
  const compact = phase ?? (body.input.at(-1)?.type === 'compaction_trigger' ? 'mid_turn' : undefined)
  const manual = compact === 'standalone_turn'
  const json = JSON.stringify({ ...ids, window_id: windowId, window_number: window,
    ...(contextWindowId ? { context_window_id: contextWindowId } : {}), model: body.model,
    request_kind: warm ? 'prewarm' : compact ? 'compaction' : 'turn',
    ...(compact ? { compaction: {
      trigger: manual ? 'manual' : 'auto',
      reason: manual ? 'user_requested' : compact === 'model_downshift' ? 'model_downshift' : 'context_limit',
      implementation: 'responses_compaction_v2', phase: compact === 'model_downshift' ? 'pre_turn' : compact, strategy: 'memento',
    } } : {}),
  })
  const headers: Record<string, string> = { 'x-codex-window-id': windowId }
  if (json.length <= 8096 && /^[\x20-\x7e]+$/.test(json)) headers['x-codex-turn-metadata'] = json
  return { ids, headers }
}

// Never include transient delivery metadata in the continuation fingerprint.
export function wsPayload(body: CreateBody, turn: TurnRoute, thread: string | undefined, window: number,
  phase?: CompactionKind, contextWindowId?: string, responsesLite = false) {
  const metadata: Fields = { ...record(body.client_metadata) }
  if (thread) {
    const { ids, headers } = turnMetadata(body, turn, thread, window, phase, contextWindowId)
    Object.assign(metadata, ids, headers)
  }
  if (turn.state) metadata[turnStateHeader] = turn.state
  if (responsesLite) metadata[WS_RESPONSES_LITE_METADATA_KEY] = 'true'
  metadata['x-codex-ws-stream-request-start-ms'] = String(Date.now())
  return { ...body, stream: true, client_metadata: metadata }
}
