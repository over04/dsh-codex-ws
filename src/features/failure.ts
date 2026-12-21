import type { LlmFailure, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { ProviderRequestId } from '@deepseek-ai/dsh-llm/brand'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { eventError, nonempty } from './wire.ts'

/** Use DSH's failure codes so its provider policy owns retry and compaction. */
export function classifyFailure(message: unknown, code: unknown, status?: number) {
  const text = [code, message].filter(value => typeof value === 'string' || typeof value === 'number').join(' ')
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized|forbidden/i.test(text)) return 'AUTH'
  if (/insufficient[_ ]quota|quota[_ ]exceeded|balance|usage_limit_reached/i.test(text)) return 'QUOTA'
  if (/context.*(length|window|exceed)|maximum context/i.test(text)) return 'CONTEXT_WINDOW_EXCEEDED'
  if (/content_filter|content_policy_violation/i.test(text)) return 'CONTENT_REFUSED'
  if (status === 429 || /rate.?limit/i.test(text)) return 'RATE_LIMIT'
  if (status === 408 || /timed?\s?out|timeout/i.test(text)) return 'TIMEOUT'
  if (status && status >= 500) return 'SERVER'
  if (status && status >= 400) return 'INVALID_REQUEST'
  if (/\b(?:401|403)\b/.test(text)) return 'AUTH'
  if (/\b429\b/.test(text)) return 'RATE_LIMIT'
  if (/\b5\d\d\b|internal server|server_error|server_is_overloaded|bad gateway|service unavailable|upstream/i.test(text)) return 'SERVER'
  if (/\b(?:400|413)\b|invalid.?request/i.test(text)) return 'INVALID_REQUEST'
  if (/websocket|connection|socket|network|fetch|terminated|premature/i.test(text)) return 'TRANSPORT'
  return 'PROVIDER_ERROR'
}

export function safeMessage(value: unknown, secret?: string): string {
  const text = nonempty(value) ?? 'provider failure'
  const masked = secret ? text.replaceAll(secret, '[redacted]') : text
  return masked.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 500)
}

function retryDelay(headers: Fields) {
  const ms = Number(headers['retry-after-ms'])
  if (Number.isFinite(ms) && ms > 0) return Math.ceil(ms)
  const raw = headers['retry-after']
  if (typeof raw !== 'string' && typeof raw !== 'number') return
  const seconds = Number(raw)
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(String(raw)) - Date.now()
  if (Number.isFinite(delay) && delay > 0) return Math.ceil(delay)
}

export function providerFailure(event: Fields, secret?: string): LlmFailure {
  const error = eventError(event)
  const headers = Object.fromEntries(Object.entries({ ...record(event.headers), ...record(error.headers) })
    .map(([key, value]) => [key.toLowerCase(), value]))
  const raw = Number(event.status ?? event.status_code ?? error.status ?? error.status_code)
  const status = Number.isInteger(raw) && raw >= 400 && raw < 600 ? raw : undefined
  const code = error.code ?? event.code ?? error.type
  const message = nonempty(error.message) ?? nonempty(event.message) ?? nonempty(code) ?? 'response failed'
  const requestId = nonempty(headers['x-request-id'] ?? headers['request-id'] ?? event.request_id ?? error.request_id)
  const delay = retryDelay(headers)
  return {
    code: classifyFailure(message, code, status),
    message: safeMessage(message, secret),
    ...(status ? { status } : {}),
    ...(delay ? { providerRetryAfterMs: delay } : {}),
    ...(requestId && requestId.length <= 256 && (!secret || !requestId.includes(secret)) ? { requestId: ProviderRequestId(requestId) } : {}),
  }
}

export function abortedFinish(message = 'request aborted by caller'): StreamChunk {
  return { type: 'finish', reason: { kind: 'aborted', failure: { message, code: 'ABORTED' } } }
}

export function errorFinish(error: unknown, { aborted = false, secret = '' } = {}): StreamChunk {
  if (aborted) return abortedFinish()
  const fields = record(error)
  const message = safeMessage(error instanceof Error ? error.message : error, secret)
  const failure = providerFailure({ type: 'error', message, code: fields.code, headers: fields.headers, status: fields.status }, secret)
  const localCode = nonempty(fields.code)
  if (localCode && ['STREAM_CLOSED', 'MALFORMED_RESPONSE', 'INVALID_REQUEST', 'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT'].includes(localCode)) {
    return { type: 'finish', reason: { kind: 'error', failure: { message, code: localCode } } }
  }
  return { type: 'finish', reason: { kind: 'error', failure } }
}

const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined

/** Responses includes both cache counters in input_tokens. DSH requires disjoint counters. */
export function usageOf(usage: unknown): TokenUsage | undefined {
  if (!isRecord(usage)) return
  const input = count(usage.input_tokens ?? usage.prompt_tokens)
  const output = count(usage.output_tokens ?? usage.completion_tokens)
  const total = count(usage.total_tokens)
  if (input === undefined && output === undefined && total === undefined) return
  const details = record(usage.input_tokens_details ?? usage.prompt_tokens_details)
  const cached = count(details.cached_tokens) ?? 0
  const written = count(details.cache_write_tokens) ?? 0
  const validCache = cached + written <= (input ?? 0)
  const reasoning = count(record(usage.output_tokens_details ?? usage.completion_tokens_details).reasoning_tokens)
  const sum = input !== undefined && output !== undefined ? count(input + output) : undefined
  const exact = total === undefined ? sum : total >= (input ?? 0) + (output ?? 0) && (sum === undefined || total === sum) ? total : undefined
  return {
    inputTokens: (input ?? 0) - (validCache ? cached + written : 0),
    outputTokens: output ?? 0,
    ...(exact !== undefined ? { totalTokens: exact } : {}),
    ...(validCache && cached ? { cacheReadTokens: cached } : {}),
    ...(validCache && written ? { cacheWriteTokens: written } : {}),
    ...(reasoning && reasoning <= (output ?? 0) ? { reasoningTokens: reasoning } : {}),
  }
}
