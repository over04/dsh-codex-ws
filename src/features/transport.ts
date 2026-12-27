import { randomUUID } from 'node:crypto'
import { poolKey, continuationBody, commitContinuation, completedSegment, configFingerprint, fingerprint, matchesCompactPrefix, missingPreviousResponse } from './continuation.ts'
import { eventError, eventUsage, failureStatus, hasResponseWork, isLifecycle, isRateLimit, isResponseMetadata, nonempty, parseEvent,
  serializeRequest, terminalType, type CreateBody, type ResponseEvent } from './wire.ts'
import { isRecord, record, type ActiveTransport, type Fields, type RecoveryListener, type Transport } from '../shared/contracts.ts'
import type { Settings } from '../host/config.ts'
import { ClockRejected, clockRejected } from './persistent.ts'
import { LiteRejected, liteRejected, RESPONSES_LITE_HEADER, WS_RESPONSES_LITE_METADATA_KEY } from './lite.ts'
import { providerHeaders } from '../host/attribution.ts'
import { failedSteerPredecessor, isBoundary, steerFallback, steeringExchange, withPending, type QueuedSteer, type Steering } from './steer.ts'
import { handshake, networkCode } from './handshake.ts'
import { RetryBudget, TransportError, checkAbort, httpFailure, httpResponseError, requestRetryDelay, resetError, transientEvent, waitForRetry } from './recovery.ts'
import { captureMetadata, promptCacheKey, rememberRoute, routeFor, turnMetadata, turnStateHeader, wsPayload,
  type CompactionKind, type SessionRoute, type TurnRoute } from './routing.ts'
export { TransportError } from './recovery.ts'

// The DSH Node host exposes Undici's WebSocket constructor with handshake headers.
declare const WebSocket: typeof import('undici-types').WebSocket
type Socket = InstanceType<typeof WebSocket>
export type RequestPath = 'ws-new' | 'ws-reused' | 'ws-delta' | 'ws-restored' | 'ws-retry' | 'sse'
// Only routing data crosses into the speculative pool, including the actual cache affinity.
export interface ReadyRoute { key: string; turn: TurnRoute; window: number; contextWindowId?: string }
interface Request {
  onReady?: (route: ReadyRoute) => void
  // A consumer may restart in place only if it can discard the interrupted attempt.
  resetPartial?: () => boolean
  budget?: RetryBudget
  steering?: Steering
  body: CreateBody
  requestId: string
  sessionId?: string
  provider?: string
  purpose?: string
  compactionPhase?: CompactionKind
  precedingResponseId?: string
  compactionTail?: { responseId: string; items: Fields[]; bound: boolean }
  turnKey?: string
  turn?: TurnRoute
  window?: number
  contextWindowId?: string
  responsesLite?: boolean
  onRecovery?: RecoveryListener
  bounded?: boolean
  signal?: AbortSignal
  onTransport?: (transport: ActiveTransport, path: RequestPath) => void
}
interface Lease {
  pool: SocketPool
  conversation: boolean
  idleUntil: number
  key: string
  socket: Socket
  maxMessageBytes?: number
  policy?: SessionTransport
  provider?: string
  responsesLite?: boolean
  generation: symbol
  continuation: ReturnType<typeof commitContinuation>
  pendingSteer?: QueuedSteer
  turn?: TurnRoute
  warmState?: string
  window?: number
  timer?: NodeJS.Timeout
  retire?: (event: Event) => void
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

const OPENAI_BETA_WEBSOCKETS = 'responses_websockets=2026-02-06'
const IDLE_POOL_SIZE = 2
const GLOBAL_IDLE_LIMIT = 32
const IDLE_SOCKET_TTL_MS = 3 * 60 * 1000
// Live conversation sockets belong to the model client. Only auxiliary leases time out.
const MAX_PENDING_EVENTS = 4096
const MAX_PENDING_BYTES = 32 * 1024 * 1024

function closeSocket(socket: Socket, reason = 'done') {
  try { socket.close(1000, reason) } catch {}
}
function reusable(entry: Lease) {
  return entry.socket.readyState === 1
}
function threadOf(request: Request) {
  return promptCacheKey(request.sessionId, request.purpose, request.provider)
}
export function requestHeaders(settings: Settings, request: Request, http = false) {
  const { body, turn, window } = request
  const session = threadOf(request)
  const requestId = session ?? request.requestId
  const model = nonempty(body.model)
  const tier = nonempty(body.service_tier)
  // The model in the JSON body is authoritative. HTTP headers cannot carry arbitrary Unicode.
  const hint = model && (tier ? `model=${model};tier=${tier}` : `model=${model}`)
  return {
    authorization: `Bearer ${settings.apiKey}`,
    ...providerHeaders(),
    originator: 'dsh-codex-ws',
    'x-codex-beta-features': 'remote_compaction_v2',
    'x-codex-exclude': 'tools',
    'x-codex-exclude-stream-fields': 'delta.sequence_number,reasoning.added.encrypted_content',
    ...(hint && hint.length <= 8096 && /^[\x20-\x7e]+$/.test(hint) ? { 'x-codex-routing-hint': hint } : {}),
    ...(http && request.responsesLite ? { [RESPONSES_LITE_HEADER]: 'true' } : {}),
    ...(session ? { 'session-id': session, 'thread-id': session } : {}),
    ...(requestId ? { 'x-client-request-id': requestId } : {}),
    ...(session && turn ? turnMetadata(body, turn, session, window ?? 0, request.compactionPhase, request.contextWindowId).headers : {}),
  }
}

// The root survives a DSH profile recomposition; the plugin module does not.
// Keep leases separate per mount, and only pass finished conversation sockets
// to a replacement in the same root. A permanent removal expires the handoff.
interface SessionTransport extends SessionRoute {
  sessionId?: string; purpose?: string; provider?: string; http: boolean; retryWsAt?: number; initialized: boolean
  used?: boolean; prewarmConfig?: string
  startup?: { done: Promise<void>; controller: AbortController; claimed: boolean; startedAt: number }
}
export interface SocketPool {
  owners: Map<string, WeakRef<object>>
  idle: Set<Lease>
  generations: Map<string | undefined, symbol>
  sessions: Map<string, SessionTransport>
}
const newPool = (): SocketPool => ({ owners: new Map(), idle: new Set(), generations: new Map(), sessions: new Map() })
const defaultPool = newPool()

// Session policy outlives a socket, but never crosses providers, credentials or
// auxiliary purposes. Only ephemeral routing metadata, never chat content.
function sessionTransport(pool: SocketPool, key: string, probe: boolean, provider?: string, sessionId?: string, purpose?: string) {
  let state: SessionTransport = pool.sessions.get(key) ?? { sessionId, provider, purpose, http: false, initialized: false }
  // A fresh foreground request may probe WS after cooldown. Change generation so a
  // late lease or retry from before the fallback cannot repopulate this connection pool.
  if (probe && state.http && state.retryWsAt !== undefined && Date.now() >= state.retryWsAt) {
    state = { ...state, turn: state.turn && { ...state.turn }, http: false, retryWsAt: undefined }
  }
  if (sessionId) {
    pool.sessions.delete(key)
    pool.sessions.set(key, state)
    if (pool.sessions.size > 1024) {
      for (const [oldest, policy] of pool.sessions) {
        if (policy.sessionId && pool.owners.has(policy.sessionId) && policy.purpose === undefined) continue
        policy.startup?.controller.abort()
        pool.sessions.delete(oldest)
        for (const lease of pool.idle) if (lease.key === oldest) remove(lease, true)
        break
      }
    }
  }
  return state
}

const HANDOFF_MS = 15_000
const handoffKey = Symbol.for('dsh-codex-ws/idle-handoff/v1')
interface Handoff { pool: SocketPool; deadline: number; timer: NodeJS.Timeout; expire(): void }
const registry: typeof globalThis & { [handoffKey]?: WeakMap<object, Handoff> } = globalThis
const handoffs = registry[handoffKey] ??= new WeakMap<object, Handoff>()

export function mountSocketPool(root?: object) {
  const previous = root && handoffs.get(root)
  const pool = newPool()
  if (root && previous) {
    handoffs.delete(root)
    clearTimeout(previous.timer)
    if (previous.pool.sessions && Date.now() < previous.deadline) {
      for (const [id, owner] of previous.pool.owners ?? []) pool.owners.set(id, owner)
      for (const [key, state] of previous.pool.sessions) {
        if (state.sessionId) {
          const keepTurn = !state.purpose && pool.owners.get(state.sessionId)?.deref()
          pool.sessions.set(key, { ...state, turn: keepTurn ? state.turn : undefined })
        }
      }
    }
    for (const entry of [...previous.pool.idle]) {
      remove(entry)
      if (Date.now() >= entry.idleUntil || Date.now() >= previous.deadline || !reusable(entry)) {
        remove(entry, true)
        continue
      }
      entry.pool = pool
      entry.policy = pool.sessions.get(entry.key)
      if (!entry.policy) { remove(entry, true); continue }
      entry.generation = generation(pool, entry.provider)
      release(entry, true, entry.idleUntil)
    }
  }
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    pool.generations.clear() // No in-flight request may enter the handoff.
    for (const state of pool.sessions.values()) {
      state.startup?.controller.abort()
      state.startup = undefined
    }
    for (const entry of pool.idle) {
      if (!root || !entry.conversation || !reusable(entry)) remove(entry, true)
    }
    if (!root) { pool.sessions.clear(); pool.owners.clear(); return }
    if (!pool.idle.size && !pool.sessions.size) return
    const owner = root
    handoffs.get(owner)?.expire()
    const expire = () => {
      clearTimeout(timer)
      if (handoffs.get(owner)?.pool === pool) handoffs.delete(owner)
      closeIdleSockets(undefined, pool)
    }
    const timer = setTimeout(expire, HANDOFF_MS)
    timer.unref?.()
    handoffs.set(owner, { pool, deadline: Date.now() + HANDOFF_MS, timer, expire })
  }
  return { pool, dispose }
}

function generation(pool: SocketPool, provider?: string) {
  const epoch = pool.generations.get(provider) ?? Symbol()
  pool.generations.set(provider, epoch)
  return epoch
}

function remove(entry: Lease, close = false) {
  entry.pool.idle.delete(entry)
  clearTimeout(entry.timer)
  entry.timer = undefined
  if (entry.retire) {
    for (const type of ['error', 'close', 'message']) entry.socket.removeEventListener(type, entry.retire)
    entry.retire = undefined
  }
  if (close) { entry.continuation = null; closeSocket(entry.socket) }
}
// Codex can publish connection-level quota updates after response.completed.
// Never let late model output, malformed data or a closed socket enter another turn.
function idleNotice(data: unknown, pending?: QueuedSteer) {
  try {
    const text = decodeText(data)
    if (text.length > MAX_PENDING_BYTES) return false
    const event = parseEvent(text)
    if (pending && event.type === 'response.steer.pending') {
      const steer = record(event.steer)
      return steer.id === pending.steerId && steer.previous_response_id === pending.responseId
    }
    return isRateLimit(event.type) && !hasResponseWork(event) && event.response == null && event.response_id == null && event.stream_id == null
  } catch { return false }
}
function release(entry: Lease, keep: boolean, idleUntil?: number) {
  const { idle, generations } = entry.pool
  if (!keep || entry.generation !== generations.get(entry.provider) || !reusable(entry) ||
      entry.policy !== entry.pool.sessions.get(entry.key) || entry.policy?.http) {
    remove(entry, true)
    return
  }
  idle.add(entry)
  entry.retire = event => {
    if (event.type === 'message' && 'data' in event && idleNotice(event.data, entry.pendingSteer)) return
    remove(entry, true)
  }
  for (const type of ['error', 'close', 'message']) entry.socket.addEventListener(type, entry.retire)
  entry.idleUntil = entry.conversation ? Infinity : idleUntil ?? Date.now() + IDLE_SOCKET_TTL_MS
  if (!entry.conversation) {
    entry.timer = setTimeout(() => remove(entry, true), Math.max(0, entry.idleUntil - Date.now()))
    entry.timer.unref?.()
  }
  const peers = [...idle].filter((other) => other.key === entry.key)
  for (const extra of peers.slice(0, -IDLE_POOL_SIZE)) remove(extra, true)
  for (const extra of [...idle].filter(other => !other.conversation).slice(0, -GLOBAL_IDLE_LIMIT)) remove(extra, true)
}
async function acquire(settings: Settings, request: Request, fresh: boolean): Promise<{
  entry: Lease; body: CreateBody; replay?: CreateBody; path: RequestPath
}> {
  checkAbort(request.signal)
  const { body, sessionId, provider, purpose } = request
  const pool = settings.socketPool ?? defaultPool
  const affinity = nonempty(body.prompt_cache_key)
  const key = poolKey(settings, sessionId, provider, purpose, affinity)
  if (!fresh) {
    const available: Lease[] = []
    for (const entry of [...pool.idle].reverse()) {
      if (!reusable(entry) || Date.now() >= entry.idleUntil) { remove(entry, true); continue }
      if (entry.key !== key) continue
      // Lite can differ only in WS metadata, which is excluded from the body fingerprint.
      if (!!entry.responsesLite !== !!request.responsesLite) { remove(entry, true); continue }
      if (entry.pendingSteer) {
        // A queued steer is socket-local. A branch, disabled feature or edited
        // input must take a clean connection and carry the complete history.
        const delta = entry.window === request.window && !request.compactionPhase &&
          (!request.precedingResponseId || request.precedingResponseId === entry.pendingSteer.responseId)
          ? withPending(continuationBody(body, entry.continuation, sessionId), entry.pendingSteer, request.steering) : undefined
        remove(entry, !delta)
        entry.pendingSteer = undefined
        if (delta) return { entry, body: delta, path: 'ws-delta' }
        continue
      }
      available.push(entry)
      // Two concurrent requests may finish in either order. Prefer the matching branch.
      const state = entry.continuation
      if (entry.window !== request.window) continue
      if (!request.compactionTail && request.precedingResponseId && request.precedingResponseId !== state?.responseId) continue
      const tail = request.compactionTail
      let candidate = body
      if (tail) {
        // DSH keeps the last answer outside the manual span. Rejoin only the
        // original, complete response; never send extra tail items as a delta.
        const trigger = body.input.at(-1)
        const length = body.input.length - 1 - (tail.bound ? tail.items.length : 0)
        if (trigger?.type !== 'compaction_trigger' || !state || state.responseId !== tail.responseId ||
            state.inputLength !== length || state.prefix.length !== length + tail.items.length) continue
        if (!tail.bound) candidate = { ...body, input: [...body.input.slice(0, -1), ...tail.items, trigger] }
      }
      const incremental = continuationBody(candidate, state, sessionId)
      if (incremental.previous_response_id) {
        remove(entry)
        return { entry, body: incremental, replay: candidate, path: 'ws-delta' }
      }
    }
    if (available.length) {
      const match = available.length > 1 ? available.find(e => matchesCompactPrefix(body, e.continuation)) : undefined
      const entry = match ?? available[0]
      remove(entry)
      return { entry, body, path: 'ws-reused' }
    }
  }
  const epoch = generation(pool, provider)
  const policy = pool.sessions.get(key)
  const { socket, maxMessageBytes } = await connect(settings, request)
  const entry: Lease = { key, socket, maxMessageBytes, policy, provider, responsesLite: request.responsesLite, generation: epoch, continuation: null,
    pool, idleUntil: 0, conversation: !!provider && !!sessionId && !!affinity && !purpose }
  return { entry, body, path: fresh ? 'ws-retry' : request.compactionTail?.bound ? 'ws-restored' : 'ws-new' }
}
function connect(settings: Settings, request: Request): Promise<{ socket: Socket; maxMessageBytes?: number }> {
  const { signal } = request
  checkAbort(signal)
  return new Promise((resolve, reject) => {
    let socket: Socket, timer: NodeJS.Timeout, settled = false
    const trace = handshake()
    const cleanup = () => {
      trace.dispose()
      clearTimeout(timer)
      socket?.removeEventListener('open', onOpen)
      socket?.removeEventListener('error', onError)
      socket?.removeEventListener('close', onClose)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true; cleanup()
      if (socket) closeSocket(socket)
      reject(error)
    }
    // Some Undici builds publish handshakeResponse *after* dispatching open.
    const onOpen = () => queueMicrotask(() => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ socket, maxMessageBytes: trace.facts.maxMessageBytes })
    })
    const rejected = (event: Event) => {
      const { status, headers, networkCode: cause } = trace.facts
      const code = cause ?? networkCode(record(event).error)
      const detail = status ? `HTTP ${status}` : code ?? nonempty(record(event).message) ?? 'handshake closed without a response'
      const error = new TransportError(`WebSocket connect failed: ${detail}`, { phase: 'connect', code })
      error.status = status
      error.headers = headers
      fail(error)
    }
    const onError = rejected, onClose = rejected
    const onAbort = () => fail(new TransportError('Request was aborted', { code: 'ABORTED' }))
    try {
      if (typeof WebSocket !== 'function') throw new Error('WebSocket unavailable')
      socket = trace.open(() => new WebSocket(settings.wsUrl, {
        headers: { ...requestHeaders(settings, request), 'openai-beta': OPENAI_BETA_WEBSOCKETS },
      }))
      socket.binaryType = 'arraybuffer'
      socket.addEventListener('open', onOpen)
      socket.addEventListener('error', onError)
      socket.addEventListener('close', onClose)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) { onAbort(); return }
      timer = setTimeout(() => fail(new TransportError('WebSocket connect timeout', { phase: 'connect' })), settings.connectTimeoutMs)
    } catch (error) {
      fail(new TransportError(`WebSocket connect failed: ${messageOf(error)}`, { phase: 'connect', code: networkCode(error) ?? 'WS_UNAVAILABLE' }))
    }
  })
}
function decodeText(data: unknown) {
  if (typeof data !== 'string') throw new Error('unsupported WebSocket message type')
  return data
}

/** A single attempt. Only the outer transaction decides whether it can be retried. */
async function* exchange(entry: Lease, settings: Settings, body: CreateBody, fresh: boolean, signal?: AbortSignal,
  source?: Steering) {
  const socket = entry.socket
  const steering = source && steeringExchange(source, frame => {
    if (signal?.aborted || socket.readyState !== 1 || terminalReceived || failure ||
        Buffer.byteLength(frame) > (entry.maxMessageBytes ?? MAX_PENDING_BYTES)) return false
    try { socket.send(frame); return true } catch { return false }
  })
  const queue: { event: ResponseEvent; bytes: number }[] = []
  let pending = 0
  let failure: TransportError | undefined, wake: (() => void) | null, timer: NodeJS.Timeout | undefined
  let terminalReceived = false
  let receivedFrame = false
  let responseId: string | undefined
  const notify = () => { const fn = wake; wake = null; fn?.() }
  const fail = (message: string, code = 'STREAM_CLOSED') => {
    if (failure || terminalReceived) return
    failure = new TransportError(message, { code })
    // Until a terminal is held, the pending input is still in the native queue
    // and can be offered on a new socket. Never replay a completed predecessor.
    if (steering?.awaitingSuccessor) { failure.workStarted = true; failure.usage = steering.heldUsage }
    clearTimeout(timer)
    closeSocket(socket)
    notify()
  }
  function enqueue(frame: ResponseEvent, bytes: number) {
    const id = nonempty(record(frame.response).id) ?? nonempty(frame.response_id)
    if (id && responseId && id !== responseId) {
      fail('Responses id changed during streaming', 'MALFORMED_RESPONSE'); return false
    }
    if (pending + bytes > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_EVENTS) {
      fail('WebSocket response queue limit exceeded', 'MALFORMED_RESPONSE'); return false
    }
    responseId = isBoundary(frame) ? undefined : responseId ?? id
    terminalReceived = terminalType(frame) !== undefined
    pending += bytes
    queue.push({ event: frame, bytes })
    return true
  }
  const connectionLost = (message: string, code?: string) => {
    if (failure || terminalReceived || signal?.aborted) return
    const predecessor = steering?.queuedFallback()
    if (!predecessor) { fail(message, code); return }
    // The terminal is from the predecessor, not the unconfirmed successor.
    // In particular, no new response.create may replay this completed request.
    if (!enqueue(predecessor, Buffer.byteLength(JSON.stringify(predecessor)))) return
    clearTimeout(timer)
    closeSocket(socket)
    notify()
  }
  const resetTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => connectionLost('WebSocket idle timeout'), settings.streamIdleTimeoutMs)
  }
  const onMessage = (event: { data: unknown }) => {
    if (failure || steering?.retire) return
    if (terminalReceived) {
      if (!idleNotice(event.data, entry.pendingSteer)) closeSocket(socket)
      return
    }
    try {
      if (typeof event.data !== 'string') { connectionLost('Unexpected binary WebSocket message'); return }
      const text = event.data
      receivedFrame = true
      const bytes = Buffer.byteLength(text)
      if (pending + bytes > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_EVENTS) {
        fail('WebSocket response queue limit exceeded', 'MALFORMED_RESPONSE')
        return
      }
      let data: ResponseEvent
      try { data = parseEvent(text) } catch { resetTimer(); return }
      if (data.stream_id != null && data.stream_id !== body.stream_id) {
        fail('Unexpected Responses stream id', 'MALFORMED_RESPONSE')
        return
      }
      const frames = steering?.handle(data) ?? [data]
      if (steering?.pending) entry.pendingSteer = steering.pending
      for (const frame of frames) {
        const size = frame === data ? bytes : Buffer.byteLength(JSON.stringify(frame))
        if (!enqueue(frame, size)) return
      }
      if (steering?.retire) {
        if (!terminalReceived) { fail('Unverified steering predecessor', 'MALFORMED_RESPONSE'); return }
        closeSocket(socket)
      }
      if (terminalReceived) clearTimeout(timer)
      else resetTimer()
      notify()
    } catch { fail('Invalid WebSocket JSON event', 'MALFORMED_RESPONSE') }
  }
  const onError = (event: Event) => connectionLost('WebSocket error before response finished: ' + (networkCode(record(event).error) ?? 'connection lost'))
  const onClose = (event: Event) => {
    const code = record(event).code
    connectionLost('WebSocket closed before response finished' + (typeof code === 'number' ? ` (${code})` : ''),
      code === 1009 && !receivedFrame ? 'websocket_message_too_large' : 'STREAM_CLOSED')
  }
  const onAbort = () => fail('Request was aborted', 'ABORTED')
  socket.addEventListener('message', onMessage)
  socket.addEventListener('error', onError)
  socket.addEventListener('close', onClose)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    checkAbort(signal)
    if (socket.readyState !== 1) throw new TransportError('WebSocket closed before send', { phase: fresh ? 'stream' : 'connect' })
    const frame = serializeRequest(body, true)
    if (entry.maxMessageBytes !== undefined && Buffer.byteLength(frame) > entry.maxMessageBytes) {
      throw new TransportError('WebSocket frame exceeds the negotiated size limit', { code: 'websocket_message_too_large' })
    }
    resetTimer()
    try { socket.send(frame) } catch { throw new TransportError('WebSocket send failed', { code: 'STREAM_CLOSED' }) }
    while (true) {
      checkAbort(signal)
      const next = queue.shift()
      if (next) {
        pending -= next.bytes
        yield next.event
        if (terminalType(next.event)) return
      } else {
        if (failure) throw failure
        await new Promise<void>((resolve) => { wake = resolve })
      }
    }
  } finally {
    steering?.close()
    steering?.abandon()
    clearTimeout(timer)
    socket.removeEventListener('message', onMessage)
    socket.removeEventListener('error', onError)
    socket.removeEventListener('close', onClose)
    signal?.removeEventListener('abort', onAbort)
  }
}

// A ready prompt skips speculation, but owns the same initial connection retry allowance.
function warmPrefix(request: Request) {
  const { input } = request.body
  if (request.purpose || !request.sessionId || !nonempty(request.body.prompt_cache_key)) return 0
  const length = input.findIndex(item => item.role !== 'developer' && item.role !== 'system')
  return length > 0 && input.slice(length).every(item => item.role === 'user') ? length : 0
}

// Called only by the idle startup worker. A real request can claim the handshake until
// generate:false is sent. Once sent, wait for its response on that exact socket.
export async function prewarmSession(settings: Settings, request: Request, idle: () => boolean = () => true) {
  const { sessionId, provider, body } = request
  const affinity = nonempty(body.prompt_cache_key)
  if (!settings.prewarm || settings.transport !== 'auto' || settings.configurationError || settings.persistent ||
      !sessionId || !provider || !affinity || request.purpose || request.compactionPhase || request.window ||
      request.signal?.aborted || body.previous_response_id || !body.input.length ||
      !body.input.every(item => item.role === 'developer' || item.role === 'system') || !idle()) return
  const pool = settings.socketPool ?? defaultPool
  const key = poolKey(settings, sessionId, provider, undefined, affinity)
  const session = sessionTransport(pool, key, false, provider, sessionId)
  const nextConfig = configFingerprint(body)
  if (session.used || session.http) return
  if (session.initialized && session.prewarmConfig === nextConfig) return
  if (session.startup) {
    session.startup.controller.abort()
    await session.startup.done
    if (session.used || session.http || !idle()) return
  }
  for (const lease of pool.idle) if (lease.key === key) remove(lease, true)
  session.initialized = true
  session.prewarmConfig = nextConfig
  const controller = new AbortController()
  // Handshake uses settings.connectTimeoutMs inside connect(); allow idle warmup
  // enough time to prefill large system prefixes while bounding foreground wait on claim.
  const idleLimit = settings.streamIdleTimeoutMs > 0 ? settings.streamIdleTimeoutMs : 300_000
  const warmupTimeoutMs = Math.min(idleLimit, Math.max(settings.connectTimeoutMs * 4, 60_000))
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(warmupTimeoutMs),
    ...(request.signal ? [request.signal] : [])])
  const turn: TurnRoute = { id: randomUUID() }
  const contextWindowId = (session.contextWindowId ??= randomUUID())
  const warm = { ...request, signal, turn, contextWindowId, body: { ...body, generate: false } }
  const prepare = async () => {
    const { entry } = await acquire(settings, warm, false)
    let keep = false
    try {
      if (signal.aborted || pool.sessions.get(key) !== session) return
      entry.window = 0
      if (session.startup?.claimed || !idle()) { keep = true; return }
      const id = await warmup(entry, settings, warm)
      if (!id || signal.aborted) return
      // Only a completed, output-free warmup can seed a continuation. The normal
      // config and prefix checks still run when the foreground request arrives.
      entry.continuation = { sessionId, responseId: id, fingerprint: nextConfig,
        inputLength: body.input.length, prefix: body.input.map(fingerprint) }
      entry.warmState = turn.state
      keep = true
    } finally {
      if (!keep && !session.used && !session.http && session.prewarmConfig === nextConfig) session.prewarmConfig = undefined
      release(entry, keep && !signal.aborted)
    }
  }
  const done = prepare().catch((error: unknown) => {
    // A rejected speculative frame never consumes the user's stream retry budget.
    if (error instanceof TransportError && error.phase === 'connect' && error.status === 426) session.http = true
  }).finally(() => { session.startup = undefined })
  session.startup = { done, controller, claimed: false, startedAt: Date.now() }
  await done
}

async function warmup(entry: Lease, settings: Settings, request: Request & { turn: TurnRoute }) {
  let id: string | undefined
  let output = false
  const payload = wsPayload(request.body, request.turn, threadOf(request), 0, undefined, request.contextWindowId, request.responsesLite)
  for await (const event of exchange(entry, settings, payload, false, request.signal)) {
    if (isResponseMetadata(event.type)) captureMetadata(request.turn, event.headers)
    const terminal = terminalType(event)
    if (terminal === 'completed') {
      const response = record(event.response)
      if (!output && (response.output === undefined || (Array.isArray(response.output) && !response.output.length))) id = nonempty(response.id)
    } else if (terminal) {
      if (!output && !hasResponseWork(event) && terminal === 'failed' && request.responsesLite &&
          liteRejected(request.body, eventError(event).message ?? event.message, failureStatus(event), eventError(event).param)) {
        settings.rememberStandardResponses?.()
      }
      // The actual prompt has not been sent. An unsupported generate:false must
      // not make ordinary Responses requests unusable on compatible relays.
      throw transientEvent(event) ?? new TransportError('WebSocket warmup rejected')
    } else if (hasResponseWork(event)) output = true
  }
  return id
}

async function* wsAttempt(settings: Settings, request: Attempt, fresh: boolean, auto: boolean) {
  const { entry, body, replay, path } = await acquire(settings, request, fresh)
  if (body.previous_response_id) rememberRoute(request.turn, entry.warmState)
  entry.warmState = undefined
  // Preserve the verified retained answer on *every* subsequent path, including HTTP.
  if (replay) request.body = replay
  const full = request.body
  if (!request.turnKey && entry.turn && body.previous_response_id && body.input[0]?.type === 'function_call_output') {
    request.turn = entry.turn
  }
  entry.turn = undefined
  entry.continuation = null
  entry.window = request.window
  let keep = false, workStarted = false, started = false
  // A missing item ID inherits the added ID or a local position, like the Rust
  // client. Positional identities never enter replay or the wire payload.
  const announced: { id?: string; type: unknown }[] = []
  let implicitOrder: boolean | undefined
  const finished: Fields[] = []
  const finishedIds = new Set<string>()
  let observed = 0
  let consistent = true
  let continued = false
  try {
    const frame = body
    request.onTransport?.('websocket', frame.previous_response_id ? 'ws-delta' : path)
    // Fixed WS also carries the host's turn; keep unscoped raw WS calls unchanged.
    const routed = auto || !!request.turnKey || !!request.compactionPhase
    const payload = routed ? wsPayload(frame, request.turn, request.thread, request.window, request.compactionPhase, request.contextWindowId, request.responsesLite)
      : request.responsesLite ? { ...frame, client_metadata: { ...record(frame.client_metadata), [WS_RESPONSES_LITE_METADATA_KEY]: 'true' } } : frame
    for await (const event of exchange(entry, settings, payload, fresh, request.signal, request.steering)) {
      continued ||= isBoundary(event)
      if (routed && isResponseMetadata(event.type)) captureMetadata(request.turn, event.headers)
      const terminal = terminalType(event)
      if (request.onReady && !terminal) notifyReady(request, entry.key, event)
      workStarted ||= hasResponseWork(event) || !!failedSteerPredecessor(event)
      if (!workStarted && terminal === 'failed') {
        const status = failureStatus(event)
        const expired = !started && event.type === 'error' && (!status || status === 400) &&
          eventError(event).code === 'websocket_connection_limit_reached'
        if ((auto || !fresh) && (expired || (frame.previous_response_id && missingPreviousResponse(event)))) {
          throw resetError(event, expired)
        }
      }
      started ||= isLifecycle(event.type)
      if (typeof event.output_index === 'number') {
        implicitOrder ??= false
        if (implicitOrder) consistent = false
        observed = Math.max(observed, event.output_index + 1)
      }
      if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
        const added = event.type === 'response.output_item.added'
        const item = record(event.item)
        const implicit = event.output_index === undefined
        implicitOrder ??= implicit
        const i = implicit ? (added ? announced.length : finished.length) : event.output_index
        const id = nonempty(item.id)
        if (implicit !== implicitOrder || typeof i !== 'number' || !Number.isSafeInteger(i) || i < 0) consistent = false
        else if (added) {
          if (i !== announced.length) consistent = false
          else announced.push({ id, type: item.type })
        } else {
          const prior = announced[i]
          const key = id ?? prior?.id
          const call = item.type === 'function_call' && nonempty(item.call_id)
          const identity = key ? `id:${key}` : call ? `call:${call}` : `slot:${i}`
          if (finishedIds.has(identity) || finished[i] || (announced.length ? !prior : i !== finished.length) ||
              (prior && (prior.type !== item.type || (id && prior.id && id !== prior.id)))) consistent = false
          else {
            finished[i] = item
            finishedIds.add(identity)
          }
        }
        if (implicit) observed = Math.max(observed, announced.length, finished.length)
      }
      yield event
      if (!terminal || steerFallback(event)) continue
      const interrupted = terminal === 'incomplete' && record(record(event.response).incomplete_details).reason === 'interrupted'
      const response = completedSegment(event, finished.filter(Boolean))
      if (response) {
        checkAbort(request.signal)
        // A steered reply spans multiple response IDs; never bind it as one baseline.
        // Interrupted work may have an unfinished active item: it is not in items_added.
        if (!continued && consistent && (interrupted || !observed || observed === finishedIds.size)) {
          entry.continuation = commitContinuation(full, response, request.sessionId)
        }
        if (entry.continuation && Array.isArray(response.output) && response.output.some((item: unknown) => record(item).type === 'function_call')) {
          entry.turn = request.turn
        }
        keep = true
      }
    }
  } finally { release(entry, keep && !request.signal?.aborted) }
}

export async function* websocketEvents(settings: Settings, request: Request) {
  yield* runTransport(settings, 'websocket', request)
}

export function closeSession(pool: SocketPool, sessionId: string) {
  pool.owners.delete(sessionId)
  for (const [key, state] of pool.sessions) {
    if (state.sessionId === sessionId) {
      state.startup?.controller.abort()
      pool.sessions.delete(key)
    }
  }
  for (const entry of pool.idle) if (entry.policy?.sessionId === sessionId) remove(entry, true)
}

export function closeIdleSockets(provider?: string, pool: SocketPool = defaultPool) {
  const { idle, generations } = pool
  // In-flight requests can finish, but cannot repopulate a disabled provider's pool.
  if (provider === undefined) generations.clear()
  else generations.delete(provider)
  for (const [key, state] of pool.sessions) {
    if (provider === undefined || state.provider === provider) {
      state.startup?.controller.abort()
      pool.sessions.delete(key)
    }
  }
  for (const entry of [...idle]) {
    if (provider === undefined || entry.provider === provider) remove(entry, true)
  }
}

// Fallback always uses the full logical request, never a WS suffix.
export async function* sseEvents(settings: Settings, request: Request) {
  for (let retries = 0; ; retries++) {
    try {
      yield* sseAttempt(settings, request)
      return
    } catch (error) {
      checkAbort(request.signal)
      const limit = settings.requestMaxRetries ?? 4
      const delay = requestRetryDelay(error, retries, limit)
      if (delay === undefined) throw error
      if (delay >= 10_000) request.onRecovery?.({ kind: 'retry', attempt: retries + 1, limit })
      await waitForRetry(delay, request.signal)
    }
  }
}

// Like Codex, deliver completion immediately. Give chunked HTTP/1.1 a bounded
// chance to consume the trailing terminator and return the socket to the pool.
async function drainFinalChunk(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let remaining = Buffer.byteLength('data: [DONE]\r\n\r\n')
  const timer = setTimeout(() => { void reader.cancel().catch(() => {}) }, 100)
  timer.unref?.()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      if (!value.length || value.length > remaining) break
      remaining -= value.length
    }
    await reader.cancel()
  } catch { /* Response delivery already completed. */ }
  finally { clearTimeout(timer) }
}

async function* sseAttempt(settings: Settings, request: Request) {
  const { signal } = request
  checkAbort(signal)
  const body = { ...request.body }
  for (const key of ['type', 'previous_response_id', 'background', 'stream_id', 'generate']) delete body[key]
  if (request.turn) {
    const thread = threadOf(request)
    if (thread) {
      const meta = turnMetadata(body, request.turn, thread, request.window ?? 0, request.compactionPhase, request.contextWindowId)
      body.client_metadata = { ...record(body.client_metadata), ...meta.ids, ...meta.headers }
    }
  }
  const headers = {
    ...requestHeaders(settings, request, true),
    ...(request.turn?.state ? { [turnStateHeader]: request.turn.state } : {}),
    accept: 'text/event-stream',
    'content-type': 'application/json',
  }
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let timedOut = false
  let receivedHeaders = false
  const cancel = () => {
    controller.abort()
    void reader?.cancel().catch(() => {})
  }
  const arm = () => {
    clearTimeout(timer)
    if (settings.streamIdleTimeoutMs > 0) {
      timer = setTimeout(() => { timedOut = true; cancel() }, settings.streamIdleTimeoutMs)
    }
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    arm()
    request.onTransport?.('sse', 'sse')
    const response = await fetch(settings.sseUrl, {
      method: 'POST', redirect: 'error', headers, body: serializeRequest(body, false), signal: controller.signal,
    })
    receivedHeaders = true
    if (response.ok) rememberRoute(request.turn, response.headers.get(turnStateHeader))
    if (!response.ok) {
      const receivedAt = performance.now()
      const text = await response.text().catch(() => '')
      let envelope: Fields = {}
      try { envelope = record(JSON.parse(text)) } catch { /* HTTP status is sufficient */ }
      throw httpResponseError(response.status, Object.fromEntries(response.headers), envelope, text, receivedAt)
    }
    if (!response.body) throw new TransportError('SSE response has no body', { code: 'STREAM_CLOSED' })
    const incoming = response.body.getReader()
    reader = incoming
    const decoder = new TextDecoder()
    const chunked = response.headers.get('transfer-encoding')?.toLowerCase() === 'chunked'
    let buffer = ''
    let skipLF = false
    let responseId: string | undefined
    arm()
    while (true) {
      checkAbort(signal)
      const result = await incoming.read()
      checkAbort(signal)
      if (timedOut) throw new TransportError('SSE idle timeout')
      let chunk = result.done ? decoder.decode() : decoder.decode(result.value, { stream: true })
      // CRLF can straddle transport chunks. Handle bare CR as an SSE line break too.
      if (skipLF && chunk.startsWith('\n')) chunk = chunk.slice(1)
      if (chunk) skipLF = chunk.endsWith('\r')
      buffer += chunk.replace(/\r\n?/g, '\n')
      let index
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const data = frame.split('\n').filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n').trim()
        if (!data) continue
        // Only a complete SSE data event advances the idle deadline.
        arm()
        let event
        try { event = parseEvent(data) } catch { continue }
        const id = nonempty(record(event.response).id) ?? nonempty(event.response_id)
        if (id && responseId && id !== responseId) throw new TransportError('Responses id changed during streaming', { code: 'MALFORMED_RESPONSE' })
        responseId ??= id
        checkAbort(signal)
        clearTimeout(timer)
        const terminal = terminalType(event)
        if (chunked && (terminal === 'completed' || terminal === 'incomplete')) {
          void drainFinalChunk(incoming)
          reader = undefined
        }
        yield event
        if (terminal) return
        arm()
      }
      if (buffer.length > MAX_PENDING_BYTES) throw new TransportError('SSE frame limit exceeded', { code: 'STREAM_CLOSED' })
      if (result.done) return
    }
  } catch (error) {
    checkAbort(signal)
    if (!timedOut && error instanceof TransportError) throw error
    throw httpFailure(networkCode(error), receivedHeaders, timedOut)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    if (reader || !receivedHeaders) cancel()
  }
}

interface Attempt extends Request { turn: TurnRoute; thread?: string; window: number }

function notifyReady(request: Attempt, key: string, event: ResponseEvent) {
  if (!isLifecycle(event.type) && !hasResponseWork(event)) return
  const { turn, window, contextWindowId } = request
  request.onReady?.({ key, turn, window, contextWindowId })
  request.onReady = undefined
}

export async function* runTransport(settings: Settings, transport: Transport, request: Request) {
  try { yield* recoverStream(settings, transport, request) }
  finally { request.onRecovery?.(null) }
}

// Stream and HTTP-request retries have separate budgets. A fresh socket never
// receives the old incremental frame. Only an actual WS disconnect can restart
// a partial attempt; a provider terminal or an interrupted steer cannot.
async function* recoverStream(settings: Settings, transport: Transport, request: Request) {
  const { provider, sessionId, purpose, signal } = request
  checkAbort(signal)
  const body = structuredClone(request.body)
  for (const key of ['type', 'stream', 'background', 'previous_response_id', 'generate']) delete body[key]
  const pool = settings.socketPool ?? defaultPool
  const key = poolKey(settings, sessionId, provider, purpose, nonempty(body.prompt_cache_key))
  const auto = transport === 'auto'
  const session = sessionTransport(pool, key, auto && !purpose && !request.budget?.http, provider, sessionId, purpose)
  const startup = session.startup
  if (startup) {
    startup.claimed = true
    const abort = () => startup.controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    // Match Codex startup_prewarm.rs: bound foreground wait by connectTimeoutMs from startup start.
    const remaining = Math.max(0, settings.connectTimeoutMs - (Date.now() - startup.startedAt))
    const waitTimer = setTimeout(abort, remaining)
    waitTimer.unref?.()
    try { await startup.done }
    finally { clearTimeout(waitTimer); signal?.removeEventListener('abort', abort) }
    checkAbort(signal)
  }
  const budget = request.budget ?? new RetryBudget(settings.streamMaxRetries ?? 5, auto && session.http ? 'sse' : transport)
  const waitForNetwork = settings.unboundedConnectionRetries !== false && !purpose && !!sessionId && !request.bounded
  const turn = routeFor(session, request.turnKey, body, request.window)
  const prefix = auto && !session.initialized && !budget.http && !settings.persistent ? warmPrefix(request) : 0
  const attempt: Attempt = { ...request, body, turn, thread: threadOf(request), window: session.window ?? 0, contextWindowId: session.contextWindowId }
  session.initialized = true
  session.used = true
  let fresh = false
  for (;;) {
    checkAbort(signal)
    if (auto && session.http) budget.switchToHttp()
    const http = budget.http
    const events = http ? sseEvents(settings, attempt) : wsAttempt(settings, attempt, fresh, auto)
    let work = false, ended = false
    try {
      for await (const event of events) {
        const terminal = terminalType(event)
        if (http && attempt.onReady && !terminal) notifyReady(attempt, key, event)
        if (!work) {
          work = hasResponseWork(event) || !!failedSteerPredecessor(event)
          if (work || terminal) attempt.onRecovery?.(null)
        }
        if (!work && terminal === 'failed' && settings.persistent &&
            clockRejected(body, eventError(event).message ?? event.message, failureStatus(event))) {
          throw new ClockRejected()
        }
        if (!work && terminal === 'failed' && request.responsesLite &&
            liteRejected(body, eventError(event).message ?? event.message, failureStatus(event), eventError(event).param)) {
          throw new LiteRejected()
        }
        if (!work && (terminal === 'failed' || terminal === 'incomplete')) {
          const error = transientEvent(event)
          if (error) throw error
        }
        ended ||= !!terminal
        yield event
      }
      if (!ended) throw new TransportError('Stream closed without a terminal response event', { code: 'STREAM_CLOSED' })
      return
    } catch (error) {
      checkAbort(signal)
      if (!(error instanceof TransportError) || error.workStarted || ended) throw error
      if (work && error.code !== 'STREAM_CLOSED') throw error
      if (settings.persistent && error.phase === 'request' && clockRejected(body, error.message, error.status)) {
        throw new ClockRejected()
      }
      if (request.responsesLite && error.phase === 'request' && liteRejected(body, error.message, error.status, error.param)) {
        throw new LiteRejected()
      }
      const preconnect = !fresh && prefix > 0 && error.phase === 'connect' && (error.status ?? 0) >= 500
      let fallback = false
      const delay = budget.decide(error, preconnect, waitForNetwork, notice => {
        if (notice?.kind === 'fallback') fallback = true
        else attempt.onRecovery?.(notice)
      })
      if (!http && budget.http) {
        const permanent = error.phase === 'connect' && error.status === 426
        const active = pool.sessions.get(key)
        if (active && (permanent || (active === session && !active.http))) {
          active.http = true
          active.retryWsAt = permanent ? undefined : Date.now() + Math.max(300_000, delay)
          for (const lease of pool.idle) if (lease.key === key) remove(lease, true)
        }
      }
      const handoff = work && !attempt.resetPartial?.()
      await waitForRetry(delay, signal)
      if (fallback) attempt.onRecovery?.({ kind: 'fallback' })
      if (handoff) {
        error.retryAtHost = true
        throw error
      }
      fresh = true
    }
  }
}
