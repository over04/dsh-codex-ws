import type { Settings } from '../host/config.ts'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { eventError, failureStatus, nonempty, terminalType, type CreateBody, type ResponseEvent } from './wire.ts'
import { assistantText, isTimingItem, reasoningItem, timingItem, validArguments } from './replay.ts'
import { createHash, createHmac } from 'node:crypto'

// Canonical JSON equality: object key order is irrelevant, array order and all values are exact.
export function canonical(value: unknown) {
  const wire: unknown = JSON.parse(JSON.stringify(value))
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : isRecord(v)
    ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v
  return JSON.stringify(sort(wire))
}

// WebSocket handshake headers are immutable, even if a profile changes mid-session.
export function poolKey(settings: Settings, sessionId?: string, provider?: string, purpose?: string, affinity?: string) {
  return createHash('sha256').update(JSON.stringify([settings.source, settings.wsUrl, settings.apiKey, sessionId, provider, purpose, affinity])).digest('hex')
}

export function configFingerprint(body: CreateBody) {
  // Per-frame delivery and routing metadata are not part of model context.
  const { input, client_metadata, stream_options, ...config } = body
  return fingerprint(config)
}

// Idle connections retain digests, including for input items with large inline images.
export const fingerprint = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')

// A manual DSH selection ends immediately before the last answer. Bind that
// answer to the original wire prefix and credential in the durable replay
// envelope. This authorizes reconstructing input, never using an ID on a new WS.
export function answerBinding(settings: Settings, provider: string, body: CreateBody, responseId: string,
  content: readonly unknown[], blocks: readonly unknown[]) {
  const { input, stream: _stream, ...config } = body
  const mac = createHmac('sha256', settings.apiKey)
  mac.update(canonical(['codex-ws/manual/v1', provider, settings.source, settings.baseURL, config, responseId, content, blocks]))
  // Hash items separately so large inline images never require a second full transcript.
  for (const item of input) mac.update(canonical(item))
  return mac.digest('hex')
}

// Only confirmed items belong to an interrupted response. Never replay an
// incomplete tool or unconfirmed output from its final snapshot.
export function completedSegment(event: ResponseEvent, done: Fields[]) {
  const response = record(event.response)
  const interrupted = terminalType(event) === 'incomplete' && record(response.incomplete_details).reason === 'interrupted'
  if (response.error || (!interrupted && terminalType(event) !== 'completed')) return
  const output = interrupted || done.length ? done : response.output ?? []
  return { ...response, id: nonempty(response.id), status: 'completed', output }
}

export function projectCompletedOutput(response: unknown) {
  if (!isRecord(response) || !Array.isArray(response.output) || response.error ||
      (response.status !== undefined && response.status !== 'completed')) return null
  const result: Fields[] = []
  const calls = new Set<string>()
  for (const item of response.output) {
    if (!isRecord(item) || (item.status && item.status !== 'completed')) return null
    if (isTimingItem(item)) {
      const timing = timingItem(item)
      if (!timing) return null
      result.push(timing)
    } else if (item.type === 'reasoning') {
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
      const namespace = nonempty(item.namespace)
      calls.add(id)
      result.push({ type: 'function_call', call_id: id, name: item.name, ...(namespace ? { namespace } : {}), arguments: item.arguments })
    } else return null
  }
  return result
}

export function commitContinuation(body: CreateBody, response: unknown, sessionId?: string) {
  if (!sessionId || !isRecord(response) || typeof response.id !== 'string' || !response.id.trim() || !Array.isArray(body.input)) return null
  if (body.input.at(-1)?.type === 'compaction_trigger') return null
  const output = projectCompletedOutput(response)
  if (output === null) return null
  return { sessionId, responseId: response.id, fingerprint: configFingerprint(body),
    inputLength: body.input.length, prefix: [...body.input, ...output].map(fingerprint) }
}

// A DSH pressure selection may be shorter than the last request. Use its exact
// prefix only to choose a socket; it never authorizes previous_response_id.
export function matchesCompactPrefix(body: CreateBody, state: ReturnType<typeof commitContinuation>) {
  const length = body.input.length - 1
  return !!state && !!body.prompt_cache_key && body.input.at(-1)?.type === 'compaction_trigger' &&
    length > 0 && length <= state.prefix.length && configFingerprint(body) === state.fingerprint &&
    body.input.slice(0, length).every((item, i) => fingerprint(item) === state.prefix[i])
}

export function continuationBody(body: CreateBody, state: ReturnType<typeof commitContinuation>, sessionId?: string): CreateBody {
  // V2 follows the same strict input + completed output check as chat. The
  // trigger may consume a chat baseline but can never create one (see above).
  if (!sessionId || state?.sessionId !== sessionId || !Array.isArray(body.input) ||
      (body.input.at(-1)?.type === 'compaction_trigger' && !body.prompt_cache_key) ||
      body.input.length < state.prefix.length || configFingerprint(body) !== state.fingerprint) return body
  if (!state.prefix.every((item, i) => fingerprint(body.input[i]) === item)) return body
  // A new checkpoint starts a window even if the retained prefix happens to match.
  if (body.input.slice(state.prefix.length).some(item => item.type === 'compaction')) return body
  return { ...body, previous_response_id: state.responseId, input: body.input.slice(state.prefix.length) }
}

/** Only explicit unknown-previous-response failures are safe to recover, never generic 400/network errors. */
export function missingPreviousResponse(event: ResponseEvent) {
  const error = eventError(event)
  const status = failureStatus(event)
  if (status && ![400, 404, 410, 422].includes(status)) return false
  const code = error.code ?? event.code
  if (code === 'previous_response_not_found' || code === 'previous_response_id_not_found') return true
  if (code != null && code !== 'invalid_request_error' && code !== 'invalid_request') return false
  const message = nonempty(error.message) ?? ''
  if (error.param === 'previous_response_id' && /not found|does not exist|unknown|expired/i.test(message)) return true
  // Some relays preserve only the exact gateway rejection text and HTTP status.
  return status === 400 && error.param == null && message === 'Previous response was not found. Retrying the full request.'
}
