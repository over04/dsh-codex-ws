import type { Settings } from '../host/config.ts'
import { isRecord, type Fields } from '../shared/contracts.ts'
import { eventError, nonempty, type CreateBody, type ResponseEvent } from './wire.ts'
import { assistantText, reasoningItem, validArguments } from './replay.ts'
import { createHash } from 'node:crypto'

// Canonical JSON equality: object key order is irrelevant, array order and all values are exact.
export function canonical(value: unknown) {
  const wire: unknown = JSON.parse(JSON.stringify(value))
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : isRecord(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v
  return JSON.stringify(sort(wire))
}

export function poolKey(settings: Settings, sessionId?: string, provider?: string, purpose?: string) {
  return createHash('sha256').update(JSON.stringify([settings.wsUrl, settings.apiKey, sessionId, provider, purpose])).digest('hex')
}

export function configFingerprint(body: CreateBody) {
  const { input, ...config } = body
  return fingerprint(config)
}

// Idle connections retain digests, including for input items with large inline images.
const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

export function projectCompletedOutput(response: unknown) {
  if (!isRecord(response) || !Array.isArray(response.output) || response.error ||
      (response.status !== undefined && response.status !== 'completed')) return null
  const result: Fields[] = []
  const calls = new Set<string>()
  for (const item of response.output) {
    if (!isRecord(item) || (item.status && item.status !== 'completed')) return null
    if (item.type === 'reasoning') {
      const reasoning = reasoningItem(item)
      if (reasoning) result.push(reasoning)
    } else if (item.type === 'message') {
      if (item.role !== 'assistant' || !Array.isArray(item.content)) return null
      for (const part of item.content) {
        if (!isRecord(part) || part.type !== 'output_text' || typeof part.text !== 'string') return null
        if (part.text) result.push(assistantText(part.text, item.phase))
      }
    } else if (item.type === 'function_call') {
      const id = nonempty(item.call_id)
      if (!id || calls.has(id) || !nonempty(item.name) || !validArguments(item.arguments)) return null
      calls.add(id)
      result.push({ type: 'function_call', call_id: id, name: item.name, arguments: item.arguments })
    } else return null
  }
  return result.some(item => item.type !== 'reasoning') ? result : null
}

export function commitContinuation(body: CreateBody, response: unknown, sessionId?: string) {
  if (!sessionId || !isRecord(response) || typeof response.id !== 'string' || !response.id.trim() || !Array.isArray(body.input)) return null
  if (body.input.at(-1)?.type === 'compaction_trigger') return null
  const output = projectCompletedOutput(response)
  if (output === null || output.length === 0) return null
  return { sessionId, responseId: response.id, fingerprint: configFingerprint(body),
    inputLength: body.input.length, prefix: [...body.input, ...output].map(fingerprint) }
}

export function continuationBody(body: CreateBody, state: ReturnType<typeof commitContinuation>, sessionId?: string): CreateBody {
  // V2 follows the same strict input + completed output check as chat. The
  // trigger may consume a chat baseline but can never create one (see above).
  if (!sessionId || state?.sessionId !== sessionId || !Array.isArray(body.input) ||
      (body.input.at(-1)?.type === 'compaction_trigger' && !body.prompt_cache_key) ||
      body.input.length <= state.prefix.length || configFingerprint(body) !== state.fingerprint) return body
  if (!state.prefix.every((item, i) => fingerprint(body.input[i]) === item)) return body
  // A new checkpoint starts a window even if the retained prefix happens to match.
  if (body.input.slice(state.prefix.length).some(item => item.type === 'compaction')) return body
  return { ...body, previous_response_id: state.responseId, input: body.input.slice(state.prefix.length) }
}

/** Only explicit unknown-previous-response failures are safe to recover, never generic 400/network errors. */
export function missingPreviousResponse(event: ResponseEvent) {
  const error = eventError(event)
  return error.code === 'previous_response_not_found' || error.code === 'previous_response_id_not_found' ||
    (error.param === 'previous_response_id' && /not found|does not exist|unknown|expired/i.test(nonempty(error.message) ?? ''))
}
