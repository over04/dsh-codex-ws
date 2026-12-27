import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { resolveSettings } from '../src/host/config.ts'
import { runTransport, closeIdleSockets } from '../src/features/transport.ts'
import { interceptedStream } from '../src/features/stream.ts'

// Use the runtime's own Undici rather than a simulated ErrorEvent. Concurrent
// handshakes go to the very same URL and finish in reverse order.
test('Undici handshake failures preserve their own status, retry hint and request id only', async t => {
  const server = createServer()
  const upgrades = []
  server.on('upgrade', (req, socket) => {
    upgrades.push({ id: req.headers['x-client-request-id'], socket })
    if (upgrades.length !== 3) return
    for (const { id, socket } of upgrades.reverse()) {
      if (id === 'reset') { socket.destroy(); continue }
      socket.end(`HTTP/1.1 ${id} Rejected\r\nX-Request-ID: request-${id}\r\nRetry-After: 2\r\n` +
        'Set-Cookie: must-not-leak\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { closeIdleSockets(); server.close() })
  const config = resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: 'local-test' })
  const results = await Promise.allSettled(['426', '503', 'reset'].map(requestId => Array.fromAsync(
    runTransport({ ...config, streamMaxRetries: 0 }, 'websocket', { requestId, body: { input: [] }, signal: AbortSignal.timeout(2500) }))))
  for (const [i, status] of [426, 503, undefined].entries()) {
    const error = results[i].reason
    assert.equal(error.phase, 'connect')
    assert.equal(error.status, status)
    if (status) {
      assert.match(error.message, new RegExp(`HTTP ${status}`))
      assert.deepEqual(error.headers, { 'x-request-id': 'request-' + status, 'retry-after': '2' })
    } else assert.match(error.message, /UND_ERR_SOCKET|ECONNRESET/)
    assert.doesNotMatch(JSON.stringify(error), /local-test|must-not-leak/)
  }
})

test('fixed WS counts unexpected handshake statuses against the stream budget but stops on typed runtime denials', async t => {
  const server = createServer()
  const denial = Buffer.from(JSON.stringify({ error: { code: 'runtime_instance_revoked' } })).toString('base64')
  let attempts = 0, revoked = false
  server.on('upgrade', (_, socket) => {
    const status = ++attempts === 1 ? '503 Unavailable' : '401 Unauthorized'
    const extra = revoked ? 'X-Error-Json: ' + denial + '\r\n' : ''
    socket.end(`HTTP/1.1 ${status}\r\n${extra}Retry-After: 0\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { closeIdleSockets(); server.close() })
  const settings = resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: 'local-test', streamMaxRetries: 2 })
  for (revoked of [false, true]) {
    const before = attempts
    const result = await Array.fromAsync(interceptedStream({ provider: 'local', model: 'model', messages: [],
      signal: AbortSignal.timeout(2500) }, async () => ({ settings, transport: 'websocket' }), {}))
    assert.equal(attempts - before, revoked ? 1 : 3)
    assert.equal(result.at(-1).reason.failure.code, 'AUTH')
    assert.equal(result.at(-1).reason.failure.status, 401)
  }
})

test('a terminal handshake refusal reaches DSH with no HTTP replay and no blank message', async t => {
  const server = createServer()
  let count = 0
  server.on('upgrade', (_, socket) => {
    count++
    socket.end('HTTP/1.1 400 Bad Request\r\nX-Request-ID: rejection\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { closeIdleSockets(); server.close() })
  const settings = resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: 'local-test' })
  const result = await Array.fromAsync(interceptedStream({ provider: 'local', model: 'model', messages: [],
    sessionId: 'example', signal: AbortSignal.timeout(2500) }, async () => ({ settings, transport: 'auto' }), {}))
  assert.equal(count, 1)
  assert.deepEqual(result.at(-1).reason.failure, { code: 'INVALID_REQUEST', status: 400, requestId: 'rejection',
    message: 'WebSocket connect failed: HTTP 400' })
})

test('a real upgrade refusal stays on HTTP even beyond the temporary cooldown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let attempts = 0, posts = 0
  const server = createServer((_req, res) => {
    posts++
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"type":"response.completed","response":{"id":"ok","output":[]}}\n\n')
  })
  server.on('upgrade', (_, socket) => {
    attempts++
    socket.end('HTTP/1.1 426 Upgrade Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { closeIdleSockets(); server.closeAllConnections(); server.close() })
  const settings = resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: 'local-test' })
  const send = () => Array.fromAsync(runTransport(settings, 'auto', { sessionId: 'stable', provider: 'test',
    requestId: 'test', signal: AbortSignal.timeout(3000), body: { input: [] } }))
  await send()
  t.mock.timers.tick(900000)
  await send()
  assert.equal(attempts, 1)
  assert.equal(posts, 2)
})
