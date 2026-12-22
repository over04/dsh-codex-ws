import { createHash, randomUUID } from 'node:crypto'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { record, type Fields } from '../shared/contracts.ts'
import type { CreateBody } from './wire.ts'

export const turnStateHeader = 'x-codex-turn-state'
export interface TurnRoute { key?: string; id: string; state?: string }
export interface SessionRoute { turn?: TurnRoute; checkpoint?: string; window?: number }

// GenerateOptions has no turn number. A durable *human* input ID survives tool
// steps and reconnects. Never key routing by user text, an injected reminder or a fork.
export function turnKey(messages: GenerateOptions['messages']) {
  for (let i = messages.length - 1; i >= 0; --i) {
    const message = messages[i]
    if (message.role !== 'user') continue
    if (!('source' in message)) return
    if (message.source?.kind === 'user') return message.id
  }
}

export function routeFor(session: SessionRoute, key: string | undefined, body: CreateBody) {
  // Each installed compacted window changes the routing window, not the session.
  const checkpoint = body.input.find(item => item.type === 'compaction')?.encrypted_content
  if (typeof checkpoint === 'string') {
    const digest = createHash('sha256').update(checkpoint).digest('hex')
    if (session.checkpoint !== digest) {
      session.checkpoint = digest
      session.window = (session.window ?? 0) + 1
      session.turn = undefined
    }
  }
  if (key && session.turn?.key === key) return session.turn
  const turn = { id: randomUUID(), key }
  if (key) session.turn = turn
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

// Stamp on send, not while building the canonical body. These fields must never
// invalidate a continuation, enter history, or leak into a fallback HTTP body.
export function wsPayload(body: CreateBody, turn: TurnRoute, thread: string | undefined, window: number) {
  const metadata: Fields = { ...record(body.client_metadata) }
  if (thread) {
    const warm = body.generate === false
    const id = warm ? randomUUID() : turn.id
    const ids = { session_id: thread, thread_id: thread, turn_id: id, ...(warm ? {} : { root_turn_id: id }) }
    const windowId = thread + ':' + window
    Object.assign(metadata, ids, {
      'x-codex-window-id': windowId,
      'x-codex-turn-metadata': JSON.stringify({ ...ids, window_id: windowId, window_number: window, model: body.model,
        request_kind: warm ? 'prewarm' : body.input.at(-1)?.type === 'compaction_trigger' ? 'compaction' : 'turn' }),
    })
  }
  if (turn.state) metadata[turnStateHeader] = turn.state
  metadata['x-codex-ws-stream-request-start-ms'] = String(Date.now())
  return { ...body, stream: true, client_metadata: metadata }
}
