import assert from 'node:assert/strict'
import { test, afterEach } from 'node:test'
import { closeIdleSockets, runTransport, sseEvents } from '../src/features/transport.ts'
import { interceptedStream } from '../src/features/stream.ts'
import { resolveSettings } from '../src/host/config.ts'

const settings = { ...resolveSettings({ baseURL: 'https://relay.invalid/v1', apiKey: 'test-only' }),
  fast: 'disabled', connectTimeoutMs: 80, streamIdleTimeoutMs: 100 }
const req = { sessionId: 'same', requestId: 'r', provider: 'a', body: { input: [{ role: 'user', content: 'A' }] } }
const options = { provider: 'a', model: 'custom', sessionId: 'same', messages: [{ role: 'user', content: [{ type: 'text', text: 'A' }] }] }
const snapshot = (id, text) => ({ type: 'response.completed', response: { id, output: [
  { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
] } })
const extend = (id, text) => ({ ...req, body: { input: [...req.body.input, ...snapshot(id, text).response.output, { role: 'user', content: 'more' }] } })
const run = (request = req) => Array.fromAsync(runTransport(settings, 'auto', request))
const deliver = (...events) => socket => events.forEach(event => socket.message(event))
const oldWs = globalThis.WebSocket, oldFetch = globalThis.fetch
const connections = [], sent = [], scripts = []
function install(...actions) {
  scripts.push(...actions)
  globalThis.fetch = () => { assert.fail('unexpected HTTP replay') }
  globalThis.WebSocket = class Socket extends EventTarget {
    readyState = 0
    constructor(url, { headers }) {
      super()
      connections.push(this)
      this.headers = headers
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')) })
    }
    send(text) {
      sent.push({ socket: this, body: JSON.parse(text) })
      scripts.shift()(this)
    }
    message(value) {
      const data = typeof value === 'string' ? value : JSON.stringify(value)
      this.dispatchEvent(new MessageEvent('message', { data }))
    }
    close() {
      this.readyState = 3
      this.dispatchEvent(new Event('close'))
    }
  }
}
afterEach(() => {
  closeIdleSockets()
  globalThis.WebSocket = oldWs
  globalThis.fetch = oldFetch
  connections.length = sent.length = scripts.length = 0
})

test('branch selection, provider and purpose isolation, and WS-only fields', async () => {
  let waiting
  install(s => { waiting = s }, deliver(snapshot('B', 'second')), deliver(snapshot('C', 'third')),
    deliver(snapshot('D', 'different')), deliver(snapshot('E', 'aux')))
  const first = run()
  await new Promise(setImmediate)
  await run()
  waiting.message(snapshot('A', 'first'))
  await first
  const next = extend('B', 'second')
  await run(next)
  assert.equal(sent[2].socket, sent[1].socket)
  assert.equal(sent[2].body.previous_response_id, 'B')
  await run({ ...next, provider: 'b', body: { ...next.body, type: 'other', background: true, stream: true, previous_response_id: 'foreign' } })
  assert.equal(sent[3].body.type, 'response.create')
  for (const field of ['stream', 'background', 'previous_response_id']) assert.ok(!(field in sent[3].body))
  await run({ ...next, purpose: 'compaction' })
  assert.equal(sent[4].body.previous_response_id, undefined)
  assert.equal(connections.length, 4)
})

test('only explicit unaccepted expiry is replayed once on a fresh connection', async () => {
  const expired = { type: 'error', status: 400, error: { code: 'websocket_connection_limit_reached' } }
  install(deliver(snapshot('r1', 'first')), deliver(expired), deliver(snapshot('r2', 'new')),
    deliver(expired), deliver(expired), deliver({ type: 'response.created', response: { id: 'a' } }, expired))
  await run()
  const next = extend('r1', 'first')
  assert.deepEqual(await run(next), [snapshot('r2', 'new')])
  assert.equal(sent[1].body.previous_response_id, 'r1')
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(sent[2].body.input, next.body.input)
  assert.notEqual(sent[1].socket, sent[2].socket)
  assert.deepEqual(await run(), [expired])
  assert.equal((await run()).length, 2)
  assert.equal(sent.length, 6)
})

test('invalid frames, mismatched ids and idle timeouts retire the socket, even with a queued completion', async () => {
  const ok = snapshot('r2', 'ok')
  install(deliver('{', ok), deliver({ type: 'response.created', response: { id: 'r1' } }, ok),
    deliver({ ...ok, stream_id: 'unexpected' }), () => {}, s => s.close())
  for (const error of [/Invalid WebSocket JSON/, /id changed/, /stream id/]) await assert.rejects(run(), error)
  await assert.rejects(Array.fromAsync(runTransport({ ...settings, streamIdleTimeoutMs: 8 }, 'auto', req)), /idle timeout/)
  const stream = interceptedStream(options, async () => ({ settings, transport: 'auto' }), {})
  const chunks = await Array.fromAsync(stream)
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.failure.code, 'STREAM_CLOSED')
  assert.equal(connections.length, 5)
  assert.ok(connections.every(socket => socket.readyState === 3))
})

test('abort during handshake never falls back or sends a request', async () => {
  const controller = new AbortController()
  let closed = false
  globalThis.WebSocket = class extends EventTarget {
    constructor() { super(); queueMicrotask(() => controller.abort()) }
    close() { closed = true }
  }
  globalThis.fetch = () => assert.fail('unexpected HTTP request')
  await assert.rejects(run({ ...req, signal: controller.signal }), /aborted/)
  assert.equal(closed, true)
})

test('errors after provider output do not cause a second attempt', async () => {
  const delta = { type: 'response.output_text.delta', delta: 'partial' }
  const missing = { type: 'error', error: { code: 'previous_response_not_found' } }
  install(deliver(snapshot('r1', 'first')), deliver(delta, missing))
  await run()
  assert.deepEqual(await run(extend('r1', 'first')), [delta, missing])
  assert.equal(sent.length, 2)
})

test('SSE fallback handles split CRLF, UTF-8, multiple data lines and stops on the terminal frame', async () => {
  const terminal = snapshot('r', '中文')
  const lines = ': keep-alive\r\n\r\ndata: {"type":"response.created",\r\ndata: "response":{"id":"r"}}\r\n\r\n' +
    'data: ' + JSON.stringify(terminal) + '\r\n\r\ndata: broken\r\n\r\n'
  let cancelled = false
  globalThis.WebSocket = class { constructor() { throw Error('no ws') } }
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body)
    assert.equal(body.stream, true)
    assert.equal(init.redirect, 'error')
    for (const key of ['stream_id', 'type', 'generate', 'previous_response_id']) assert.ok(!(key in body))
    return new Response(new ReadableStream({
      start(controller) { for (const byte of Buffer.from(lines)) controller.enqueue(Uint8Array.of(byte)) },
      cancel() { cancelled = true },
    }))
  }
  const result = await run({ ...req, body: { ...req.body, type: 'response.create', stream_id: 'main', generate: false, previous_response_id: 'bad' } })
  assert.deepEqual(result, [{ type: 'response.created', response: { id: 'r' } }, terminal])
  assert.ok(cancelled)
})

test('HTTP fallback retains error facts and rejects a stalled or nonterminal SSE stream', async () => {
  const stream = () => Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'sse' }), {}))
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'invalid key test-only' } }),
    { status: 401, headers: { 'x-request-id': 'a', 'retry-after-ms': '12' } })
  assert.deepEqual((await stream())[0].reason.failure, {
    code: 'AUTH', status: 401, message: 'invalid key [redacted]', requestId: 'a', providerRetryAfterMs: 12,
  })
  globalThis.fetch = async () => new Response('data: [DONE]\n\n')
  assert.equal((await stream())[0].reason.failure.code, 'STREAM_CLOSED')
  globalThis.fetch = async () => new Response(new ReadableStream({}))
  await assert.rejects(Array.fromAsync(sseEvents({ ...settings, streamIdleTimeoutMs: 8 }, req)), /idle timeout/)
})

test('an explicit missing-id error with partial output does not permit a replay', async () => {
  const failed = { type: 'response.failed', response: {
    error: { code: 'previous_response_not_found' }, output: snapshot('other', 'partial').response.output,
  } }
  install(deliver(snapshot('r1', 'first')), deliver(failed))
  await run()
  assert.deepEqual(await run(extend('r1', 'first')), [failed])
  assert.equal(sent.length, 2)
})

test('a failed recovery connection never adds a third HTTP request in auto mode', async () => {
  install(deliver(snapshot('r1', 'first')), deliver({ type: 'error', error: { code: 'previous_response_not_found' } }))
  await run()
  globalThis.WebSocket = class { constructor() { throw Error('reconnect failed') } }
  let http = 0
  globalThis.fetch = async () => { http++; return new Response('') }
  await assert.rejects(run(extend('r1', 'first')), /reconnect failed/)
  assert.equal(http, 0)
})

test('cancellation while a DSH credential is pending terminates without opening a socket', { timeout: 1000 }, async () => {
  install()
  const controller = new AbortController()
  const stream = interceptedStream({ ...options, signal: controller.signal }, () => new Promise(() => {}), {})
  const output = Array.fromAsync(stream)
  controller.abort()
  const chunks = await output
  assert.equal(chunks.length, 1)
  assert.equal(chunks[0].reason.kind, 'aborted')
  assert.equal(connections.length, 0)
})

test('switching a provider to SSE leaves other providers and their continuations intact', async () => {
  const seen = []
  install(deliver(snapshot('a', 'one')), deliver(snapshot('b', 'two')), deliver(snapshot('b2', 'three')))
  await run({ ...req, onTransport: mode => seen.push(mode) })
  await run({ ...req, provider: 'b' })
  closeIdleSockets('a')
  assert.equal(connections[0].readyState, 3)
  assert.equal(connections[1].readyState, 1)
  await run({ ...extend('b', 'two'), provider: 'b' })
  assert.equal(sent[2].socket, connections[1])
  assert.equal(sent[2].body.previous_response_id, 'b')
  assert.deepEqual(seen, ['websocket'])
})
