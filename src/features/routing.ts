import { createHash, randomUUID } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { record, type Fields } from '../shared/contracts.ts'
import type { CreateBody } from './wire.ts'

export const turnStateHeader = 'x-codex-turn-state'
export interface TurnRoute { key?: string; id: string; state?: string }
export interface SessionRoute { turn?: TurnRoute; checkpoint?: string; window?: number }

/** Stable, provider-acceptable cache key from a session id (≤64 chars of [A-Za-z0-9_-]). */
export function promptCacheKey(sessionId?: string, purpose?: string) {
  if (!sessionId) return
  if (!purpose && /^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return sessionId
  return createHash('sha256').update(JSON.stringify([sessionId, purpose])).digest('hex')
}

// Fallback for non-agent callers. The host supplies openTurnStartSeq for live turns.
export function turnKey(messages: GenerateOptions['messages']) {
  for (let i = messages.length - 1; i >= 0; --i) {
    const message = messages[i]
    if (message.role !== 'user') continue
    if (!('source' in message)) return
    if (message.source?.kind === 'user') return message.id
  }
}

export function routeFor(session: SessionRoute, key: string | undefined, body: CreateBody) {
  // A mid-turn checkpoint replaces the input window, not the turn. Keep the
  // original sampling route even though the next frame must send a full input.
  const checkpoint = body.input.find(item => item.type === 'compaction')?.encrypted_content
  if (typeof checkpoint === 'string') {
    const digest = createHash('sha256').update(checkpoint).digest('hex')
    if (session.checkpoint !== digest) {
      session.checkpoint = digest
      session.window = (session.window ?? 0) + 1
    }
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
export function turnMetadata(body: CreateBody, turn: TurnRoute, thread: string, window: number) {
  const warm = body.generate === false
  const ids = { session_id: thread, thread_id: thread, turn_id: turn.id, ...(warm ? {} : { root_turn_id: turn.id }) }
  const windowId = thread + ':' + window
  const json = JSON.stringify({ ...ids, window_id: windowId, window_number: window, model: body.model,
    request_kind: warm ? 'prewarm' : body.input.at(-1)?.type === 'compaction_trigger' ? 'compaction' : 'turn' })
  const headers: Record<string, string> = { 'x-codex-window-id': windowId }
  if (json.length <= 8096 && /^[\x20-\x7e]+$/.test(json)) headers['x-codex-turn-metadata'] = json
  return { ids, headers }
}

// Never include transient delivery metadata in the continuation fingerprint.
export function wsPayload(body: CreateBody, turn: TurnRoute, thread: string | undefined, window: number) {
  const metadata: Fields = { ...record(body.client_metadata) }
  if (thread) {
    const { ids, headers } = turnMetadata(body, turn, thread, window)
    Object.assign(metadata, ids, headers)
  }
  if (turn.state) metadata[turnStateHeader] = turn.state
  metadata['x-codex-ws-stream-request-start-ms'] = String(Date.now())
  return { ...body, stream: true, client_metadata: metadata }
}
