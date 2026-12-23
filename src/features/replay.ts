import { createHash } from 'node:crypto'
import type { ReplayEnvelope } from '@deepseek-ai/dsh-llm'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { nonempty } from './wire.ts'

export interface ReplayRoute {
  provider: string
  model: string
  baseURL?: string
  source?: string
  persistent?: boolean
}

export function endpoint(route: ReplayRoute) {
  return createHash('sha256').update(route.baseURL ?? '').digest('hex')
}

export function messagePhase(value: unknown) {
  return value === 'commentary' || value === 'partial_answer' || value === 'final_answer' ? value : undefined
}

// Hosted clock events are wire history, never assistant prose or local function calls.
// Rebuild only known fields: the same projection is used for the WS prefix and full replay.
export function isTimingItem(item: Fields) {
  return item.type === 'reasoning_deadline' || item.type === 'current_time_reminder' ||
    item.type === 'clock_call' || item.type === 'clock_call_output'
}

export function timingItem(item: Fields): Fields | undefined {
  const { type, deadline, reason, current_time, call_id, output } = item
  const id = nonempty(item.id)
  const base = id ? { type, id } : { type }
  if (type === 'reasoning_deadline' && nonempty(deadline)) {
    return { ...base, deadline, ...(nonempty(reason) ? { reason } : {}) }
  }
  if (type === 'current_time_reminder' && nonempty(current_time)) return { ...base, current_time }
  if (type === 'clock_call' && nonempty(call_id)) return { ...base, call_id }
  if (type === 'clock_call_output' && nonempty(call_id) && typeof output === 'string') return { ...base, call_id, output }
}

export function replayTiming(value: unknown) {
  return Array.isArray(value) ? value.flatMap<Fields>(item => timingItem(record(item)) ?? []) : []
}

export function assistantText(text: string, phase?: unknown) {
  const valid = messagePhase(phase)
  return { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }], ...(valid ? { phase: valid } : {}) }
}

/** Only opaque reasoning items can be replayed with store:false. Never turn reasoning into user text. */
export function reasoningItem(item: Fields) {
  if (item.type !== 'reasoning' || !nonempty(item.encrypted_content)) return
  const summary = Array.isArray(item.summary) ? item.summary.flatMap(part =>
    isRecord(part) && part.type === 'summary_text' && typeof part.text === 'string'
      ? [{ type: 'summary_text', text: part.text }] : []) : []
  return { type: 'reasoning', summary, encrypted_content: item.encrypted_content }
}

export function validArguments(value: unknown) {
  if (typeof value !== 'string') return false
  try { return isRecord(JSON.parse(value)) } catch { return false }
}

// The native pi-ai Responses adapter encodes both ids in one DSH tool-call id.
export function wireCallId(id: string) {
  return id.replace(/\|fc_[\w-]+$/, '')
}

export function replayEnvelope(route: ReplayRoute, blocks: Fields[], responseId: unknown, calls: boolean): ReplayEnvelope {
  return {
    response: {
      // Override data belongs only to the override endpoint. Native pi-ai degrades it to neutral history.
      kind: route.source === 'plugin' ? 'codex-ws' : 'pi-ai', version: 2, api: 'openai-responses',
      provider: route.provider, model: route.model, endpoint: endpoint(route), stopReason: calls ? 'toolUse' : 'stop',
      ...(nonempty(responseId) ? { responseId } : {}),
    },
    blocks,
  }
}

export function replayBlocks(source: unknown, route: ReplayRoute, blocks: readonly { type: string }[]): Fields[] {
  if (!isRecord(source) || source.provider !== route.provider || source.model !== route.model) return []
  const envelope = record(source.replayState)
  const response = record(envelope.response)
  if (response.kind !== (route.source === 'plugin' ? 'codex-ws' : 'pi-ai') || response.version !== 2 ||
      response.provider !== route.provider || response.model !== route.model || response.api !== 'openai-responses' ||
      ((response.endpoint !== undefined || route.source === 'plugin') && response.endpoint !== endpoint(route)) ||
      !Array.isArray(envelope.blocks) || envelope.blocks.length !== blocks.length ||
      !envelope.blocks.every((value, i) => isRecord(value) && value.type === blocks[i].type)) return []
  return envelope.blocks.map(record)
}

export function readSignature(value: unknown) {
  if (typeof value !== 'string') return {}
  try { return record(JSON.parse(value)) } catch { return {} }
}
