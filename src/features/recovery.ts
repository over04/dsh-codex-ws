import { record, type Fields, type RecoveryListener, type Transport } from '../shared/contracts.ts'
import { providerFailure, retryDelay, terminalProviderCode } from './failure.ts'
import { eventError, eventUsage, failureStatus, hasResponseWork, nonempty, type ResponseEvent } from './wire.ts'

type Phase = 'connect' | 'request' | 'stream'
type ErrorDetails = { phase?: Phase; code?: string | number }
export class TransportError extends Error {
  readonly phase: Phase
  readonly code?: string | number
  status?: number
  errorType?: string
  detailCode?: string
  retryAt?: number
  param?: string
  headers?: Fields
  workStarted = false
  usage?: unknown
  exhausted = false
  retryAtHost = false
  constructor(message: string, { phase = 'stream', code }: ErrorDetails = {}) {
    super(message)
    this.name = 'TransportError'
    this.phase = phase
    this.code = code
  }
}

export function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new TransportError('Request was aborted', { code: 'ABORTED' })
}

// Durations inferred from a typed Responses error are not wire headers. Keep
// one monotonic deadline across the HTTP, stream and fallback decisions.
function captureAdvice(error: TransportError, delay: number | undefined) {
  if (delay !== undefined) error.retryAt = performance.now() + delay
}

function remainingAdvice(error: TransportError) {
  if (error.retryAt === undefined) return retryDelay(error.headers ?? {})
  return Math.max(0, Math.ceil(error.retryAt - performance.now()))
}

function eventFailure(error: TransportError, event: ResponseEvent) {
  const failure = providerFailure(event)
  error.headers = failure.requestId ? { 'x-request-id': failure.requestId } : undefined
  captureAdvice(error, failure.providerRetryAfterMs)
  return error
}

export function resetError(event: ResponseEvent, expired: boolean) {
  const error = new TransportError(expired ? 'WebSocket connection expired' : 'Previous response not found', { code: 'WS_RESET' })
  // A refused continuation is retryable even if it was wrapped in a 400.
  return eventFailure(error, event)
}

// HTTP and wrapped WS errors share the API bridge. A failed diagnostic-body read
// still has its original HTTP status; it is not a successful stream that broke.
export function httpResponseError(status: number, headers: Fields, envelope: Fields, text = '', receivedAt?: number) {
  const detail = record(envelope.error)
  const blocked = status === 403 && text.includes('Cloudflare') && text.includes('blocked')
  const message = nonempty(detail.message) ?? nonempty(record(envelope.detail).message) ?? nonempty(envelope.message)
  const error = new TransportError(message ?? (blocked ? 'Access blocked by Cloudflare' : `HTTP ${status}`), {
    phase: 'request', code: nonempty(detail.code) ?? status,
  })
  error.status = status
  error.errorType = nonempty(detail.type)
  error.detailCode = nonempty(record(envelope.detail).code)
  error.param = nonempty(detail.param)
  error.headers = Object.fromEntries(Object.entries(headers).filter(([name]) =>
    /^(?:x-(?:(?:oai-|openai-|ms-)?request-id|error-json)|request-id|retry-after)$/i.test(name)))
  captureAdvice(error, retryDelay(headers, receivedAt))
  error.workStarted = hasResponseWork({ ...envelope, type: 'error' })
  error.usage = eventUsage(envelope)
  return error
}

// Match protocol/error.rs::retry_policy after codex-api's typed error mapping.
// A bare 401, 403, 404 or 422 is UnexpectedStatus, not a typed denial.
function retryPolicy(error: TransportError) {
  const { status, code } = error
  if (status === 400 || terminalProviderCode(status, nonempty(code), error.errorType, error.headers, error.detailCode)) return 'never'
  if (status === 429) return 'limit'
  if (status === undefined || status === 503) {
    if (code === 'server_is_overloaded') return 'overloaded'
    if (code === 'policy_capacity_unavailable') return 'capacity'
  }
  return 'backoff'
}

// A response.failed is a stream error, not an HTTP status from a nested field.
// Only a content filter can retry an incomplete response. The caller guards
// committed input and output before attempting to replay provider failures.
export function transientEvent(event: ResponseEvent) {
  if (hasResponseWork(event)) return
  if (event.type === 'response.incomplete') {
    if (record(record(event.response).incomplete_details).reason === 'content_filter') {
      return new TransportError('Response incomplete: content_filter', { code: 'content_filter' })
    }
    return
  }
  if (event.type !== 'response.failed' && event.type !== 'error') return
  const detail = eventError(event)
  const code = nonempty(detail.code) ?? nonempty(event.code)
  const status = event.type === 'error' ? failureStatus(event) : undefined
  // Only wsAttempt can prove a refused continuation belongs to this connection.
  if (code === 'previous_response_not_found' || code === 'previous_response_id_not_found' || code === 'websocket_connection_limit_reached') return
  if (event.type === 'error' && !status && code !== 'server_is_overloaded' && code !== 'policy_capacity_unavailable' &&
      code !== 'websocket_message_too_large') return
  const error = new TransportError(nonempty(detail.message) ?? nonempty(event.message) ?? code ?? 'response failed', { code })
  error.status = status
  error.errorType = nonempty(detail.type)
  error.detailCode = nonempty(record(event.detail).code)
  error.headers = record(event.headers)
  if (retryPolicy(error) === 'never' && code !== 'websocket_message_too_large') return
  return eventFailure(error, event)
}

// Only initial HTTP connection errors qualify for network waiting. A reset during
// a response is a stream failure, even when the low-level cause has the same code.
const connectionCodes = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'ENETUNREACH', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETDOWN',
  'ECONNREFUSED', 'EADDRNOTAVAIL', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT',
])
export function httpFailure(reason: string | undefined, receivedHeaders: boolean, timedOut: boolean) {
  const connecting = !receivedHeaders && !timedOut && !!reason && connectionCodes.has(reason)
  const message = timedOut ? 'SSE idle timeout' : `SSE connection failed: ${reason ?? 'connection lost'}`
  return new TransportError(message, {
    phase: receivedHeaders ? 'stream' : connecting ? 'connect' : 'request',
    code: connecting ? reason : 'STREAM_CLOSED',
  })
}

function backoff(retries: number) {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(200 * 2 ** retries * (0.9 + Math.random() * 0.2)))
}

// Codex retries the HTTP request before handing failures to the stream loop.
// Never retry a terminal event, a billed error body, or a response that has begun.
export function requestRetryDelay(error: unknown, retries: number, limit: number) {
  if (!(error instanceof TransportError) || retries >= limit || error.phase === 'stream' ||
      error.workStarted || error.code === 'ABORTED' || (error.status !== undefined && error.status < 500)) return
  return remainingAdvice(error) ?? backoff(retries)
}

// Mirror codex-rs ResponsesStreamRetryState. Stream retries and an HTTP switch
// are one decision, never nested in a second DSH normal-policy retry loop.
export class RetryBudget {
  private retries = 0
  private networkDelay = 5000
  private readonly limit: number
  private readonly canFallback: boolean
  private fallback: boolean
  constructor(limit: number, transport: Transport) {
    this.limit = limit
    this.fallback = transport === 'sse'
    this.canFallback = transport === 'auto'
  }
  get http() { return this.fallback }
  switchToHttp() {
    if (this.fallback) return
    this.fallback = true
    this.retries = 0
  }

  decide(error: TransportError, warmup: boolean, waitForNetwork = false, notify?: RecoveryListener) {
    const { status, code } = error
    if (error.workStarted || error.exhausted || code === 'ABORTED' || (!warmup && code === 'MALFORMED_RESPONSE')) throw error
    const advice = remainingAdvice(error)
    const switchNow = !this.http && ((error.phase === 'connect' && status === 426) || code === 'websocket_message_too_large' || code === 'WS_UNAVAILABLE')
    if (switchNow && !this.canFallback) throw error
    if (warmup && !switchNow) return advice ?? 0
    const policy = retryPolicy(error)
    if (policy === 'never' && !switchNow) throw error
    if (policy !== 'backoff' && advice === undefined && !switchNow) {
      error.exhausted = true
      throw error
    }
    if (this.http && waitForNetwork && error.phase === 'connect' && status === undefined) {
      const delay = this.networkDelay
      this.networkDelay = Math.min(60_000, delay * 2)
      notify?.({ kind: 'network' })
      return delay
    }
    if (!switchNow && this.retries < this.limit) {
      const delay = advice ?? backoff(this.retries)
      this.retries++
      // Release Codex keeps the first WS retry quiet except for long, server-
      // directed overloads and ordinary HTTP 429 RetryLimit responses.
      const longWait = advice !== undefined && advice >= 10_000 && (policy === 'limit' || policy === 'overloaded')
      if (this.http || this.retries > 1 || longWait) {
        notify?.({ kind: 'retry', attempt: this.retries, limit: this.limit })
      }
      return delay
    }
    if (!this.http && this.canFallback) {
      this.switchToHttp()
      notify?.({ kind: 'fallback' })
      return advice ?? 0
    }
    error.exhausted = true
    throw error
  }
}

export async function waitForRetry(ms: number, signal?: AbortSignal) {
  checkAbort(signal)
  // Node turns timers above 2^31−1 ms into 1 ms. Never shorten a server deadline.
  while (ms > 0) {
    const interval = Math.min(ms, 2_147_483_647)
    await new Promise<void>(resolve => {
      const timer = setTimeout(finish, interval)
      function finish() {
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        resolve()
      }
      signal?.addEventListener('abort', finish, { once: true })
    })
    checkAbort(signal)
    ms -= interval
  }
}
