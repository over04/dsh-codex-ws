import type { LlmFailure, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { ProviderRequestId } from '@deepseek-ai/dsh-llm/brand'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { eventError, failureStatus, nonempty } from './wire.ts'

// codex-api/{error,api_bridge}.rs and protocol/error.rs distinguish typed denials
// from an unexpected HTTP status. A bare 401/403 is not a runtime denial.
const spendLimits = new Set(['api_key_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_spend_limit_exceeded'])
const runtimeDenials = new Set(['runtime_assertion_invalid', 'runtime_instance_paused', 'runtime_instance_revoked', 'invalid_agent_instance_assertion'])
const workspaceDenials = new Set(['invalid_workspace_selected', 'codex_workspace_access_denied', 'daybreak_red_strong_session_required', 'access_program_not_enabled'])
const invalidInputs = new Set(['invalid_prompt', 'invalid_access_program', 'unsupported_access_program', 'audio_too_large',
  'audio_too_short', 'invalid_audio', 'invalid_audio_data', 'invalid_audio_format', 'missing_audio_sample_rate'])
const refusals = new Set(['cyber_policy', 'bio_policy', 'misalignment_policy_violation', 'content_policy_violation'])

function identityCode(headers: Fields) {
  const value = normalizedHeaders(headers)['x-error-json']
  if (typeof value !== 'string' || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value) || value.length % 4) return
  try {
    const body = record(JSON.parse(Buffer.from(value, 'base64').toString('utf8')))
    return nonempty(record(body.error).code)
  } catch { return }
}

// A returned code stops stream retries and preserves a non-retryable DSH diagnosis.
export function terminalProviderCode(status: number | undefined, code: string | undefined, type?: string, headers: Fields = {}, detailCode?: string) {
  if (status === 401 || status === 403) {
    const identity = identityCode(headers)
    if (runtimeDenials.has(code ?? '') || runtimeDenials.has(identity ?? '')) return 'AUTH'
    if (status === 403 && workspaceDenials.has(detailCode ?? code ?? identity ?? '')) return 'AUTH'
  }
  if (status === 429 && (type === 'usage_limit_reached' || type === 'usage_not_included' || type === 'insufficient_quota' ||
      code === 'organization_usage_limit_exceeded')) return 'QUOTA'
  if (!code) return
  if (status === undefined || status === 429) {
    if (spendLimits.has(code) || code === 'credit_balance_exhausted' || code === 'insufficient_quota') return 'QUOTA'
    if (code === 'flex_unavailable') return 'PROVIDER_ERROR'
  }
  if ((status === undefined || status === 403) && code === 'inference_hook_denied') return 'AUTH'
  if ((status === undefined || status === 400 || status === 403 || status === 404) && code === 'model_not_found') return 'INVALID_REQUEST'
  if (status === 403 && code === 'misalignment_policy_violation') return 'CONTENT_REFUSED'
  if (status === undefined || status === 400) {
    if (code === 'context_length_exceeded') return 'CONTEXT_WINDOW_EXCEEDED'
    if (code === 'budget_reached') return 'QUOTA'
    if (invalidInputs.has(code)) return 'INVALID_REQUEST'
    if (refusals.has(code)) return 'CONTENT_REFUSED'
  }
  if (status === undefined) {
    if (code === 'usage_not_included') return 'QUOTA'
    if (code === 'daybreak_red_strong_session_required' || code === 'access_program_not_enabled') return 'AUTH'
  }
}

/** Use DSH's failure codes so its provider policy owns retry and compaction. */
export function classifyFailure(message: unknown, code: unknown, status?: number) {
  const text = [code, message].filter(value => typeof value === 'string' || typeof value === 'number').join(' ')
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized|forbidden/i.test(text)) return 'AUTH'
  if (code === 'slow_down' || code === 'rate_limit_exceeded') return 'RATE_LIMIT'
  if (code === 'server_is_overloaded' || code === 'policy_capacity_unavailable') return 'SERVER'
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

// JSON event headers, like real HTTP headers, are case-insensitive. Ignore invalid
// values rather than letting a malformed nested header mask valid outer advice.
function normalizedHeaders(value: unknown) {
  const headers: Fields = Object.create(null)
  for (const [name, raw] of Object.entries(record(value))) {
    if ((typeof raw === 'number' || typeof raw === 'string') && /^[\t\x20-\x7e]*$/.test(String(raw))) {
      headers[name.toLowerCase()] = String(raw)
    }
  }
  return headers
}

// http-client/src/retry_after.rs accepts integer seconds or HTTP dates, not
// decimal seconds, vendor-specific millisecond headers, or generic JS dates.
export function retryDelay(headers: Fields, receivedAt?: number) {
  const value = nonempty(normalizedHeaders(headers)['retry-after'])?.trim()
  if (!value) return
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000
    if (!Number.isSafeInteger(ms)) return
    return Math.max(0, ms - (receivedAt === undefined ? 0 : Math.floor(performance.now() - receivedAt)))
  }
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value) &&
      !/^[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT$/.test(value) &&
      !/^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(value)) return
  const when = Date.parse(value.endsWith(' GMT') ? value : value + ' GMT')
  if (Number.isFinite(when)) return Math.max(0, when - Date.now())
}

function rateLimitDelay(code: unknown, message: string) {
  if (code !== 'rate_limit_exceeded' && code !== 'slow_down') return
  const match = /try again in\s*(\d+(?:\.\d+)?)\s*(seconds?|ms|s)/i.exec(message)
  if (!match) return
  const delay = match[2].toLowerCase() === 'ms' ? Math.floor(Number(match[1])) : Math.ceil(Number(match[1]) * 1000)
  if (Number.isSafeInteger(delay)) return delay
}

export function providerFailure(event: Fields, secret?: string): LlmFailure {
  const error = eventError(event)
  const inner = normalizedHeaders(error.headers)
  const outer = normalizedHeaders(event.headers)
  const headers = { ...outer, ...inner }
  const status = failureStatus(event)
  const code = error.code ?? event.code ?? error.type
  const message = nonempty(error.message) ?? nonempty(event.message) ?? nonempty(code) ?? 'response failed'
  const requestId = nonempty(headers['x-request-id'] ?? headers['x-oai-request-id'] ?? headers['x-openai-request-id'] ??
    headers['x-ms-request-id'] ?? headers['request-id'] ?? event.request_id ?? error.request_id)
  const failed = event.type === 'response.failed'
  const delay = retryDelay(inner) ?? (failed ? rateLimitDelay(error.code, message) : retryDelay(outer))
  const terminal = terminalProviderCode(failed ? undefined : status, nonempty(error.code ?? event.code),
    nonempty(error.type), outer, nonempty(record(event.detail).code))
  return {
    code: terminal ?? classifyFailure(message, code, status),
    message: safeMessage(message, secret),
    ...(status ? { status } : {}),
    ...(delay !== undefined ? { providerRetryAfterMs: delay } : {}),
    ...(requestId && requestId.length <= 256 && (!secret || !requestId.includes(secret)) ? { requestId: ProviderRequestId(requestId) } : {}),
  }
}

// DSH normal mode retries these codes at the agent step boundary. Keep the
// provider status and diagnosis but do not invite a second paid generation.
const normalRetries = new Set(['INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'])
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
  const failure = { ...providerFailure({ type: 'error', error: { code: fields.code, type: fields.errorType, message },
    headers: fields.headers, status: fields.status }, secret),
    ...(typeof fields.retryAt === 'number' ? { providerRetryAfterMs: Math.max(0, Math.ceil(fields.retryAt - performance.now())) } : {}),
  }
  if (fields.exhausted === true && failure.code !== 'AUTH') {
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

// Snapshots within ONE response are cumulative. A partial terminal report must
// not turn an already reported output count into zero, or add the same tokens twice.
export function mergeUsage(previous: unknown, update: unknown): unknown {
  if (!isRecord(update)) return previous
  if (!isRecord(previous)) return update
  const input = count(update.input_tokens ?? update.prompt_tokens)
  const output = count(update.output_tokens ?? update.completion_tokens)
  return {
    input_tokens: input ?? previous.input_tokens ?? previous.prompt_tokens,
    output_tokens: output ?? previous.output_tokens ?? previous.completion_tokens,
    total_tokens: count(update.total_tokens) ?? (input == null && output == null ? previous.total_tokens : undefined),
    input_tokens_details: { ...record(previous.input_tokens_details ?? previous.prompt_tokens_details),
      ...record(update.input_tokens_details ?? update.prompt_tokens_details) },
    output_tokens_details: { ...record(previous.output_tokens_details ?? previous.completion_tokens_details),
      ...record(update.output_tokens_details ?? update.completion_tokens_details) },
  }
}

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
