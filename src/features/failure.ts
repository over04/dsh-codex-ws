import type { LlmFailure, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { ProviderRequestId } from '@deepseek-ai/dsh-llm/brand'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { eventError, failureStatus, nonempty } from './wire.ts'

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

export function retryDelay(headers: Fields) {
  const ms = headers['retry-after-ms']
  if ((typeof ms === 'number' || typeof ms === 'string') && /^\d+(?:\.\d+)?$/.test(String(ms)) && Number.isFinite(Number(ms))) {
    return Math.ceil(Number(ms))
  }
  const raw = headers['retry-after']
  if (typeof raw !== 'string' && typeof raw !== 'number') return
  const value = String(raw).trim()
  const delay = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : /[A-Za-z]/.test(value) ? Date.parse(value) - Date.now() : NaN
  if (Number.isFinite(delay)) return Math.max(0, Math.ceil(delay))
}

export function providerFailure(event: Fields, secret?: string): LlmFailure {
  const error = eventError(event)
  const headers = Object.fromEntries(Object.entries({ ...record(event.headers), ...record(error.headers) })
    .map(([key, value]) => [key.toLowerCase(), value]))
  const status = failureStatus(event)
  const code = error.code ?? event.code ?? error.type
  const message = nonempty(error.message) ?? nonempty(event.message) ?? nonempty(code) ?? 'response failed'
  const requestId = nonempty(headers['x-request-id'] ?? headers['request-id'] ?? event.request_id ?? error.request_id)
  const delay = retryDelay(headers)
  return {
    code: classifyFailure(message, code, status),
    message: safeMessage(message, secret),
    ...(status ? { status } : {}),
    ...(delay !== undefined ? { providerRetryAfterMs: delay } : {}),
    ...(requestId && requestId.length <= 256 && (!secret || !requestId.includes(secret)) ? { requestId: ProviderRequestId(requestId) } : {}),
  }
}

// DSH normal mode retries these codes at the agent step boundary. Keep the
// provider status and diagnosis but do not invite a second paid generation.
const normalRetries = new Set(['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'])
export function guardReplay(chunk: StreamChunk, workStarted: boolean): StreamChunk {
  if (!workStarted || chunk.type !== 'finish' || chunk.reason.kind !== 'error') return chunk
  const { failure } = chunk.reason
  if (!normalRetries.has(failure.code)) return chunk
  return { ...chunk, reason: { kind: 'error', failure: {
    ...failure, code: 'CODEX_REPLAY_BLOCKED',
    message: `已收到输出或用量信号，停止自动重试以免重复计费。${failure.code}: ${failure.message}`,
  } } }
}

export function abortedFinish(message = 'request aborted by caller'): StreamChunk {
  return { type: 'finish', reason: { kind: 'aborted', failure: { message, code: 'ABORTED' } } }
}

export function errorFinish(error: unknown, { aborted = false, secret = '' } = {}): StreamChunk {
  if (aborted) return abortedFinish()
  const fields = record(error)
  const message = safeMessage(error instanceof Error ? error.message : error, secret)
  const failure = providerFailure({ type: 'error', message, code: fields.code, headers: fields.headers, status: fields.status }, secret)
  if (fields.exhausted === true) {
    return { type: 'finish', reason: { kind: 'error', failure: { ...failure, code: 'CODEX_RETRY_EXHAUSTED' } } }
  }
  const localCode = nonempty(fields.code)
  if (localCode && ['STREAM_CLOSED', 'MALFORMED_RESPONSE', 'INVALID_REQUEST', 'UNSUPPORTED_OPTION',
    'UNSUPPORTED_REASONING_EFFORT', 'REASONING_DEADLINE_EXCEEDED'].includes(localCode)) {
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
  // Preserve an explicit miss; an absent counter is unknown, not a reported zero.
  const cached = count(details.cached_tokens)
  const written = count(details.cache_write_tokens) ?? 0
  const cacheTotal = (cached ?? 0) + written
  const validCache = input !== undefined && cacheTotal <= input
  const reasoning = count(record(usage.output_tokens_details ?? usage.completion_tokens_details).reasoning_tokens)
  const sum = input !== undefined && output !== undefined ? count(input + output) : undefined
  const exact = total === undefined ? sum : total >= (input ?? 0) + (output ?? 0) && (sum === undefined || total === sum) ? total : undefined
  return {
    inputTokens: (input ?? 0) - (validCache ? cacheTotal : 0),
    outputTokens: output ?? 0,
    ...(exact !== undefined ? { totalTokens: exact } : {}),
    ...(validCache && cached !== undefined ? { cacheReadTokens: cached } : {}),
    ...(validCache && written ? { cacheWriteTokens: written } : {}),
    ...(reasoning && reasoning <= (output ?? 0) ? { reasoningTokens: reasoning } : {}),
  }
}
