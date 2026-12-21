import type { Settings } from '../host/config.ts'
import { isRecord, record } from '../shared/contracts.ts'
import type { CreateBody, ResponseEvent } from './wire.ts'
import { createHash } from 'node:crypto'

// Canonical JSON equality: object key order is irrelevant, array order and all values are exact.
export function canonical(value: unknown) {
  const wire: unknown = JSON.parse(JSON.stringify(value))
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : isRecord(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v
  return JSON.stringify(sort(wire))
}

export function poolKey(settings: Settings, sessionId?: string) {
  return createHash('sha256').update(JSON.stringify([settings.wsUrl, settings.apiKey, sessionId ?? null])).digest('hex')
}

export function configFingerprint(body: CreateBody) {
  const { input, ...config } = body
  return fingerprint(config)
}

// Idle connections retain digests, including for input items with large inline images.
const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

/** Match buildCreateBody's assistant replay: all text concatenated, then ordered function calls. */
export function projectCompletedOutput(response: unknown) {
  if (!isRecord(response) || !Array.isArray(response.output)) return null
  let text = ''
  const calls = []
  for (const item of response.output) {
    if (!isRecord(item)) return null
    if (item.type === 'reasoning') continue // buildCreateBody does not replay reasoning blocks.
    if (item.type === 'message') {
      if (item.role !== 'assistant' || !Array.isArray(item.content)) return null
      for (const part of item.content) {
        if (!isRecord(part) || part.type !== 'output_text' || typeof part.text !== 'string') return null
        text += part.text
      }
    } else if (item.type === 'function_call') {
      if (typeof item.call_id !== 'string' || typeof item.name !== 'string' || typeof item.arguments !== 'string') return null
      calls.push({ type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments })
    } else return null
  }
  const result = text ? [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }] : []
  return [...result, ...calls]
}

export function commitContinuation(body: CreateBody, response: unknown, sessionId?: string) {
  if (!sessionId || !isRecord(response) || typeof response.id !== 'string' || !response.id || !Array.isArray(body.input)) return null
  const output = projectCompletedOutput(response)
  if (output === null || output.length === 0) return null
  return { sessionId, responseId: response.id, fingerprint: configFingerprint(body),
    prefix: [...body.input, ...output].map(fingerprint) }
}

export function continuationBody(body: CreateBody, state: ReturnType<typeof commitContinuation>, sessionId?: string): CreateBody {
  if (!sessionId || state?.sessionId !== sessionId || !Array.isArray(body.input) ||
      body.input.length <= state.prefix.length || configFingerprint(body) !== state.fingerprint) return body
  if (!state.prefix.every((item, i) => fingerprint(body.input[i]) === item)) return body
  return { ...body, previous_response_id: state.responseId, input: body.input.slice(state.prefix.length) }
}

/** Only explicit unknown-previous-response failures are safe to recover, never generic 400/network errors. */
export function missingPreviousResponse(event: ResponseEvent) {
  const error = event?.type === 'error' ? (event.error ?? event) : event?.type === 'response.failed' ? record(event.response).error : null
  if (!isRecord(error)) return false
  return error.code === 'previous_response_not_found' || error.code === 'previous_response_id_not_found' ||
    (error.param === 'previous_response_id' && /not found|does not exist|unknown|expired/i.test(String(error.message ?? '')))
}
