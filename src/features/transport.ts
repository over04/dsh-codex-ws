import { poolKey, continuationBody, commitContinuation, matchesCompactPrefix, missingPreviousResponse } from './continuation.ts'
import { eventError, eventUsage, failureStatus, hasResponseWork, isLifecycle, isRateLimit, nonempty, parseEvent,
  terminalType, type CreateBody, type ResponseEvent } from './wire.ts'
import { isRecord, record, type ActiveTransport, type Fields, type Transport } from '../shared/contracts.ts'
import type { Settings } from '../host/config.ts'
import { providerHeaders } from '../host/attribution.ts'

// The DSH Node host exposes Undici's WebSocket constructor with handshake headers.
declare const WebSocket: typeof import('undici-types').WebSocket
type Socket = InstanceType<typeof WebSocket>
export type RequestPath = 'ws-new' | 'ws-reused' | 'ws-delta' | 'ws-restored' | 'ws-retry' | 'sse'
interface Request {
  body: CreateBody
  requestId: string
  sessionId?: string
  provider?: string
  purpose?: string
  compactionTail?: { responseId: string; items: Fields[]; bound: boolean }
  signal?: AbortSignal
  onTransport?: (transport: ActiveTransport, path: RequestPath) => void
}
interface Lease {
  pool: SocketPool
  conversation: boolean
  idleUntil: number
  key: string
  socket: Socket
  createdAt: number
  provider?: string
  generation: symbol
  continuation: ReturnType<typeof commitContinuation>
  timer?: NodeJS.Timeout
  retire?: (event: Event) => void
}
type ErrorDetails = { phase?: 'connect' | 'stream'; code?: string | number }
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const socketMessage = (event: Event) => 'message' in event ? String(event.message) : 'network error'

const OPENAI_BETA_WEBSOCKETS = 'responses_websockets=2026-02-06'
const IDLE_POOL_SIZE = 2
const GLOBAL_IDLE_LIMIT = 32
const IDLE_SOCKET_TTL_MS = 3 * 60 * 1000
// A user may be reading the answer before issuing /compact. Only conversation
// leases with a cache identity get the longer budget. Never send keepalives.
const CHAT_IDLE_TTL_MS = 30 * 60 * 1000
const MAX_SOCKET_AGE_MS = 50 * 60 * 1000
const MAX_PENDING_EVENTS = 4096
const MAX_PENDING_BYTES = 32 * 1024 * 1024

export class TransportError extends Error {
  readonly phase: 'connect' | 'stream'
  readonly code?: string | number
  status?: number
  headers?: Fields
  workStarted = false
  usage?: unknown
  constructor(message: string, { phase = 'stream', code }: ErrorDetails = {}) {
    super(message)
    this.name = 'TransportError'
    this.phase = phase
    this.code = code
  }
}
function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new TransportError('Request was aborted', { code: 'ABORTED' })
}
function closeSocket(socket: Socket, reason = 'done') {
  try { socket.close(1000, reason) } catch {}
}
function reusable(entry: Lease) {
  return entry.socket.readyState === 1 && Date.now() - entry.createdAt < MAX_SOCKET_AGE_MS
}
function sessionHeader(body: CreateBody) {
  const cacheKey = nonempty(body.prompt_cache_key)
  return cacheKey && /^[a-zA-Z0-9_-]{1,64}$/.test(cacheKey) ? cacheKey : undefined
}
export function requestHeaders(settings: Settings, { requestId, body }: Request) {
  const session = sessionHeader(body)
  return {
    authorization: `Bearer ${settings.apiKey}`,
    ...providerHeaders(),
    originator: 'dsh-codex-ws',
    ...(session ? { 'session-id': session, 'thread-id': session } : {}),
    ...(requestId ? { 'x-client-request-id': requestId } : {}),
  }
}

// The root survives a DSH profile recomposition; the plugin module does not.
// Keep leases separate per mount, and only pass finished conversation sockets
// to a replacement in the same root. A permanent removal expires the handoff.
export interface SocketPool { idle: Set<Lease>; generations: Map<string | undefined, symbol> }
const newPool = (): SocketPool => ({ idle: new Set(), generations: new Map() })
const defaultPool = newPool()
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
    for (const entry of [...previous.pool.idle]) {
      remove(entry)
      if (Date.now() >= entry.idleUntil || Date.now() >= previous.deadline || !reusable(entry)) {
        remove(entry, true)
        continue
      }
      entry.pool = pool
      entry.generation = generation(pool, entry.provider)
      release(entry, true, entry.idleUntil)
    }
  }
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    pool.generations.clear() // No in-flight request may enter the handoff.
    for (const entry of pool.idle) {
      if (!root || !entry.conversation || !reusable(entry)) remove(entry, true)
    }
    if (!root || !pool.idle.size) return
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
function idleNotice(data: unknown) {
  try {
    const text = decodeText(data)
    if (text.length > MAX_PENDING_BYTES) return false
    const event = parseEvent(text)
    return isRateLimit(event.type) && !hasResponseWork(event) && event.response == null && event.response_id == null && event.stream_id == null
  } catch { return false }
}
function release(entry: Lease, keep: boolean, idleUntil?: number) {
  const { idle, generations } = entry.pool
  if (!keep || entry.generation !== generations.get(entry.provider) || !reusable(entry)) { remove(entry, true); return }
  idle.add(entry)
  entry.retire = event => {
    if (event.type === 'message' && 'data' in event && idleNotice(event.data)) return
    remove(entry, true)
  }
  for (const type of ['error', 'close', 'message']) entry.socket.addEventListener(type, entry.retire)
  const deadline = idleUntil ?? Date.now() + (entry.conversation ? CHAT_IDLE_TTL_MS : IDLE_SOCKET_TTL_MS)
  entry.idleUntil = Math.min(deadline, entry.createdAt + MAX_SOCKET_AGE_MS)
  entry.timer = setTimeout(() => remove(entry, true), Math.max(0, entry.idleUntil - Date.now()))
  entry.timer.unref?.()
  const peers = [...idle].filter((other) => other.key === entry.key)
  for (const extra of peers.slice(0, -IDLE_POOL_SIZE)) remove(extra, true)
  for (const extra of [...idle].slice(0, -GLOBAL_IDLE_LIMIT)) remove(extra, true)
}
async function acquire(settings: Settings, request: Request, fresh: boolean): Promise<{
  entry: Lease; body: CreateBody; replay?: CreateBody; path: RequestPath
}> {
  checkAbort(request.signal)
  const { body, sessionId, provider, purpose } = request
  const pool = settings.socketPool ?? defaultPool
  const affinity = sessionHeader(body)
  const key = poolKey(settings, sessionId, provider, purpose, affinity)
  if (!fresh) {
    const available: Lease[] = []
    for (const entry of [...pool.idle].reverse()) {
      if (!reusable(entry) || Date.now() >= entry.idleUntil) { remove(entry, true); continue }
      if (entry.key !== key) continue
      available.push(entry)
      // Two concurrent requests may finish in either order. Prefer the matching branch.
      const state = entry.continuation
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
  const createdAt = Date.now()
  const socket = await connect(settings, request).catch(error => {
    if (fresh && error instanceof TransportError && error.phase === 'connect') {
      // A recovery attempt already followed a response.create. Never add an HTTP attempt.
      throw new TransportError(error.message, { code: 'STREAM_CLOSED' })
    }
    throw error
  })
  const entry: Lease = { key, socket, createdAt, provider, generation: epoch, continuation: null,
    pool, idleUntil: 0, conversation: !!provider && !!sessionId && !!affinity && !purpose }
  return { entry, body, path: fresh ? 'ws-retry' : request.compactionTail?.bound ? 'ws-restored' : 'ws-new' }
}
function connect(settings: Settings, request: Request): Promise<Socket> {
  const { signal } = request
  checkAbort(signal)
  return new Promise((resolve, reject) => {
    let socket: Socket, timer: NodeJS.Timeout, settled = false
    const cleanup = () => {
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
    const onOpen = () => { if (settled) return; settled = true; cleanup(); resolve(socket) }
    const onError = (event: Event) => fail(new TransportError(`WebSocket connect failed: ${socketMessage(event)}`, { phase: 'connect' }))
    const onClose = () => fail(new TransportError('WebSocket closed during connect', { phase: 'connect' }))
    const onAbort = () => fail(new TransportError('Request was aborted', { code: 'ABORTED' }))
    try {
      if (typeof WebSocket !== 'function') throw new Error('WebSocket unavailable')
      socket = new WebSocket(settings.wsUrl, { headers: { ...requestHeaders(settings, request), 'openai-beta': OPENAI_BETA_WEBSOCKETS } })
      socket.binaryType = 'arraybuffer'
      socket.addEventListener('open', onOpen)
      socket.addEventListener('error', onError)
      socket.addEventListener('close', onClose)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) { onAbort(); return }
      timer = setTimeout(() => fail(new TransportError('WebSocket connect timeout', { phase: 'connect' })), settings.connectTimeoutMs)
    } catch (error) { fail(new TransportError(`WebSocket connect failed: ${messageOf(error)}`, { phase: 'connect' })) }
  })
}
function decodeText(data: unknown) {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return new TextDecoder('utf-8', { fatal: true }).decode(data)
  throw new Error('unsupported WebSocket message type')
}

/** One attempt; every failure after send is stream-phase (unsafe to transparently retry). */
async function* exchange(entry: Lease, settings: Settings, body: CreateBody, fresh: boolean, signal?: AbortSignal) {
  const socket = entry.socket
  const queue: { event: ResponseEvent; bytes: number }[] = []
  let pending = 0
  let failure: TransportError | undefined, wake: (() => void) | null, timer: NodeJS.Timeout | undefined
  let terminalReceived = false
  let responseId: string | undefined
  const notify = () => { const fn = wake; wake = null; fn?.() }
  const fail = (message: string, code = 'STREAM_CLOSED') => {
    if (failure || terminalReceived) return
    failure = new TransportError(message, { code })
    clearTimeout(timer)
    closeSocket(socket)
    notify()
  }
  const resetTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => fail('WebSocket idle timeout'), settings.streamIdleTimeoutMs)
  }
  const onMessage = (event: { data: unknown }) => {
    if (failure) return
    if (terminalReceived) {
      if (!idleNotice(event.data)) closeSocket(socket)
      return
    }
    try {
      const text = decodeText(event.data)
      const bytes = Buffer.byteLength(text)
      if (pending + bytes > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_EVENTS) {
        fail('WebSocket response queue limit exceeded')
        return
      }
      const data = parseEvent(text)
      if (data.stream_id != null && data.stream_id !== body.stream_id) {
        fail('Unexpected Responses stream id', 'MALFORMED_RESPONSE')
        return
      }
      const id = nonempty(record(data.response).id) ?? nonempty(data.response_id)
      if (id && responseId && id !== responseId) {
        fail('Responses id changed during streaming', 'MALFORMED_RESPONSE')
        return
      }
      responseId ??= id
      terminalReceived = terminalType(data) !== undefined
      pending += bytes
      queue.push({ event: data, bytes })
      if (terminalReceived) clearTimeout(timer)
      else resetTimer()
      notify()
    } catch { fail('Invalid WebSocket JSON event', 'MALFORMED_RESPONSE') }
  }
  const onError = () => fail('WebSocket error before response finished')
  const onClose = () => fail('WebSocket closed before response finished')
  const onAbort = () => fail('Request was aborted', 'ABORTED')
  socket.addEventListener('message', onMessage)
  socket.addEventListener('error', onError)
  socket.addEventListener('close', onClose)
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    checkAbort(signal)
    if (socket.readyState !== 1) throw new TransportError('WebSocket closed before send', { phase: fresh ? 'stream' : 'connect' })
    const frame = JSON.stringify({ type: 'response.create', model: body.model, service_tier: body.service_tier, previous_response_id: body.previous_response_id, ...body })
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
    clearTimeout(timer)
    socket.removeEventListener('message', onMessage)
    socket.removeEventListener('error', onError)
    socket.removeEventListener('close', onClose)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function* websocketEvents(settings: Settings, request: Request) {
  checkAbort(request.signal)
  // Snapshot the full request; callers cannot mutate the baseline while the stream is running.
  let full = structuredClone(request.body)
  for (const key of ['type', 'stream', 'background', 'previous_response_id']) delete full[key]
  for (const fresh of [false, true]) {
    const { entry, body, replay, path } = await acquire(settings, { ...request, body: full }, fresh)
    // A missing previous_response_id must retry the exact same logical input.
    if (replay) full = replay
    entry.continuation = null
    let keep = false, retry = false, workStarted = false, started = false
    const buffered: ResponseEvent[] = []
    // Thin terminal snapshots need every announced item. Relays omitting all
    // added events must instead supply consecutive, uniquely identified done items.
    const announced: string[] = []
    const finished: Fields[] = []
    const finishedIds = new Set<string>()
    let observed = 0
    let consistent = true
    try {
      request.onTransport?.('websocket', path)
      for await (const event of exchange(entry, settings, body, fresh, request.signal)) {
        const terminal = terminalType(event)
        workStarted ||= hasResponseWork(event)
        if (!fresh && !workStarted && terminal === 'failed') {
          const status = failureStatus(event)
          const expired = !started && event.type === 'error' && (!status || status === 400) &&
            eventError(event).code === 'websocket_connection_limit_reached'
          if (expired || (body.previous_response_id && missingPreviousResponse(event))) {
            retry = true
            break
          }
        }
        started ||= isLifecycle(event.type)
        if (!workStarted && !terminal) {
          if (!body.previous_response_id) yield event
          else if (buffered.length < 8) buffered.push(event)
          continue
        }
        if (typeof event.output_index === 'number') observed = Math.max(observed, event.output_index + 1)
        if (event.type === 'response.output_item.added') {
          if (event.output_index !== announced.length || !isRecord(event.item) || typeof event.item.id !== 'string' || !event.item.id) consistent = false
          else announced.push(event.item.id)
        } else if (event.type === 'response.output_item.done') {
          const i = event.output_index
          const item = record(event.item)
          const id = nonempty(item.id)
          if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || !id || finishedIds.has(id) || finished[i] ||
              (announced.length ? announced[i] !== id : i !== finished.length)) consistent = false
          else { finished[i] = item; finishedIds.add(id) }
        }
        for (const previous of buffered.splice(0)) yield previous
        yield event
        if (terminal === 'completed') {
          checkAbort(request.signal)
          let response = record(event.response)
          if ((response.output === undefined || (Array.isArray(response.output) && response.output.length === 0)) &&
              consistent && finished.length && observed === finishedIds.size && announced.every((id, i) => finished[i]?.id === id)) {
            response = { ...response, output: finished }
          }
          if (Array.isArray(response.output) && response.output.length >= observed) {
            entry.continuation = commitContinuation(full, response, request.sessionId)
          }
          keep = true
        }
      }
    } finally { release(entry, keep && !request.signal?.aborted) }
    if (!retry) return
  }
}

export function closeIdleSockets(provider?: string, pool: SocketPool = defaultPool) {
  const { idle, generations } = pool
  // In-flight requests can finish, but cannot repopulate a disabled provider's pool.
  if (provider === undefined) generations.clear()
  else generations.delete(provider)
  for (const entry of [...idle]) {
    if (provider === undefined || entry.provider === provider) remove(entry, true)
  }
}

// SSE is used for Fast over HTTP and for auto before any WebSocket send.
export async function* sseEvents(settings: Settings, request: Request) {
  const { signal } = request
  checkAbort(signal)
  const body = { ...request.body }
  for (const key of ['type', 'previous_response_id', 'background', 'stream_id', 'generate']) delete body[key]
  const headers = {
    ...requestHeaders(settings, request),
    accept: 'text/event-stream',
    'content-type': 'application/json',
  }
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let timedOut = false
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
      method: 'POST', redirect: 'error', headers, body: JSON.stringify({ ...body, stream: true }), signal: controller.signal,
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let envelope: Fields = {}
      try { envelope = record(JSON.parse(text)) } catch { /* HTTP status is sufficient */ }
      const detail = record(envelope.error)
      const error = new TransportError(nonempty(detail.message) ?? 'HTTP ' + response.status, {
        code: nonempty(detail.code) ?? response.status,
      })
      error.status = response.status
      error.headers = Object.fromEntries(response.headers)
      error.workStarted = hasResponseWork({ ...envelope, type: 'error' })
      error.usage = eventUsage(envelope)
      throw error
    }
    if (!response.body) throw new TransportError('SSE response has no body', { code: 'STREAM_CLOSED' })
    reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let skipLF = false
    while (true) {
      checkAbort(signal)
      arm()
      const result = await reader.read()
      clearTimeout(timer)
      checkAbort(signal)
      if (timedOut) throw new TransportError('SSE idle timeout')
      let chunk = result.done ? decoder.decode() : decoder.decode(result.value, { stream: true })
      // CRLF can straddle transport chunks. Handle bare CR as an SSE line break too.
      if (skipLF && chunk.startsWith('\n')) chunk = chunk.slice(1)
      if (chunk) skipLF = chunk.endsWith('\r')
      buffer += chunk.replace(/\r\n?/g, '\n')
      if (result.done && buffer.trim()) buffer += '\n\n'
      let index
      while ((index = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const data = frame.split('\n').filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n').trim()
        if (!data) continue
        if (data === '[DONE]') return
        let event
        try { event = parseEvent(data) }
        catch { throw new TransportError('Invalid SSE JSON event', { code: 'MALFORMED_RESPONSE' }) }
        checkAbort(signal)
        yield event
        if (terminalType(event)) return
      }
      if (buffer.length > MAX_PENDING_BYTES) throw new TransportError('SSE frame limit exceeded', { code: 'STREAM_CLOSED' })
      if (result.done) return
    }
  } catch (error) {
    checkAbort(signal)
    if (timedOut) throw new TransportError('SSE idle timeout', { code: 'STREAM_CLOSED' })
    if (error instanceof TransportError) throw error
    throw new TransportError('SSE connection failed', { code: 'STREAM_CLOSED' })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    cancel()
  }
}

/** Auto fallback is permitted only when establishing a socket failed, never after send. */
export async function* runTransport(settings: Settings, transport: Transport, request: Request) {
  checkAbort(request.signal)
  if (transport === 'sse') { yield* sseEvents(settings, request); return }
  try { yield* websocketEvents(settings, request) }
  catch (error) {
    if (transport === 'auto' && error instanceof TransportError && error.phase === 'connect' && !request.signal?.aborted) {
      yield* sseEvents(settings, request)
      return
    }
    throw error
  }
}
