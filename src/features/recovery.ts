import type { Fields, RecoveryListener, Transport } from '../shared/contracts.ts'
import { providerFailure, retryDelay } from './failure.ts'
import { eventError, failureStatus, nonempty, type ResponseEvent } from './wire.ts'

type Phase = 'connect' | 'request' | 'stream'
type ErrorDetails = { phase?: Phase; code?: string | number }
export class TransportError extends Error {
  readonly phase: Phase
  readonly code?: string | number
  status?: number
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

export function resetError(event: ResponseEvent, expired: boolean) {
  const error = new TransportError(expired ? 'WebSocket connection expired' : 'Previous response not found', { code: 'WS_RESET' })
  // A refused continuation is retryable even if it was wrapped in a 400.
  error.headers = recoveryHeaders(providerFailure(event))
  return error
}

function recoveryHeaders(failure: ReturnType<typeof providerFailure>) {
  return {
    ...(failure.requestId ? { 'x-request-id': failure.requestId } : {}),
    ...(failure.providerRetryAfterMs !== undefined ? { 'retry-after-ms': failure.providerRetryAfterMs } : {}),
  }
}

// Control frames can be retried only before any model work. Preserve the same
// status, request id and server-directed delay as the normal stream mapper.
export function transientEvent(event: ResponseEvent) {
  const detail = eventError(event)
  const code = nonempty(detail.code) ?? nonempty(event.code)
  const status = failureStatus(event)
  // Explicit continuation errors require a matching request and are handled by
  // wsAttempt. Never broaden a conflicting 4xx into an automatic replay.
  if (code === 'previous_response_not_found' || code === 'previous_response_id_not_found' || code === 'websocket_connection_limit_reached') return
  if (status && status < 500 && status !== 408 && status !== 429 && code !== 'websocket_message_too_large') return
  const failure = providerFailure(event)
  if (code !== 'websocket_message_too_large' && !['SERVER', 'TRANSPORT', 'RATE_LIMIT', 'TIMEOUT'].includes(failure.code)) return
  const err = new TransportError(failure.message, { code: code ?? failure.code })
  err.status = status
  err.headers = recoveryHeaders(failure)
  return err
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
  return Math.floor(Math.min(30_000, 200 * 2 ** retries) * (0.9 + Math.random() * 0.2))
}

// Codex retries the HTTP request before handing failures to the stream loop.
// Never retry a terminal event, a billed error body, or a response that has begun.
export function requestRetryDelay(error: unknown, retries: number, limit: number) {
  if (!(error instanceof TransportError) || retries >= limit || error.phase === 'stream' ||
      error.workStarted || error.code === 'ABORTED' || (error.status !== undefined && error.status < 500)) return
  const delay = retryDelay(error.headers ?? {}) ?? backoff(retries)
  if (delay <= 2147483647) return delay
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
    if (error.workStarted || code === 'ABORTED' || (!warmup && code === 'MALFORMED_RESPONSE')) throw error
    if (this.http && waitForNetwork && error.phase === 'connect' && status === undefined) {
      const delay = this.networkDelay
      this.networkDelay = Math.min(60_000, delay * 2)
      notify?.({ kind: 'network' })
      return delay
    }
    const advice = retryDelay(error.headers ?? {})
    const switchNow = !this.http && (status === 426 || code === 'websocket_message_too_large' || code === 'WS_UNAVAILABLE')
    if (switchNow && !this.canFallback) throw error
    // The speculative prefix did not contain a user request. Even an unsupported
    // prewarm gets one ordinary full attempt, separately from stream retries.
    if (advice !== undefined && advice > 2147483647) { error.exhausted = true; throw error }
    if (warmup && !switchNow) return advice ?? 0
    const handshake = error.phase === 'connect'
    const retryable = status === undefined || status >= 500 || status === 408 || status === 429 ||
      (this.canFallback && handshake && ![400, 422].includes(status))
    if (!switchNow && !retryable) throw error
    if (status === 429 && advice === undefined) { error.exhausted = true; throw error }
    if (!switchNow && this.retries < this.limit) {
      const delay = advice ?? backoff(this.retries)
      this.retries++
      if (this.http || this.retries > 1 || delay >= 10_000) {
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
  if (ms > 0) await new Promise<void>(resolve => {
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    signal?.addEventListener('abort', finish, { once: true })
  })
  checkAbort(signal)
}
