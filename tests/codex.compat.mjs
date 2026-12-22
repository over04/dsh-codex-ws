// Run via dsh-plugin-tools compat exec; add --reference for local Codex CLI parity.
// Only loopback is configured. No user profile, provider account, or paid model.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { resolveSettings } from '../src/host/config.ts'
import { mountSocketPool, runTransport } from '../src/features/transport.ts'

const execute = promisify(execFile)
const reference = process.argv.includes('--reference')
const host = createRequire(process.env.DSH_CLI)
const { WebSocketServer } = host('ws')
const ws = new WebSocketServer({ noServer: true })
const traces = []
const record = text => traces.push(text)
const output = { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text: 'OK', annotations: [] }] }
const completed = (id, items) => ({ type: 'response.completed', response: { id, status: 'completed', output: items } })
const answer = [{ type: 'response.created', response: { id: 'resp_test' } },
  { type: 'response.output_item.done', item: output, output_index: 0 }, completed('resp_test', [output])]
let scenario, handshakes
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  assert.equal(body.stream, true)
  assert.equal(body.previous_response_id, undefined)
  assert.equal(body.generate, undefined)
  assert.ok(raw.includes('CHECK_LOCAL_ONLY'))
  record('SSE')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(answer.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''))
})
ws.on('headers', list => {
  if (scenario === 'limit') list.push('x-codex-websocket-max-message-bytes: 4')
})
server.on('upgrade', (req, socket, head) => {
  assert.equal(req.url, '/v1/responses')
  assert.equal(req.headers['openai-beta'], 'responses_websockets=2026-02-06')
  handshakes++
  if (scenario === '426' || scenario === '503' || (scenario === 'once' && handshakes === 1)) {
    const status = scenario === '426' ? 426 : 503
    record('WS:' + status)
    socket.end(`HTTP/1.1 ${status} Rejected\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
    return
  }
  record('WS:101')
  ws.handleUpgrade(req, socket, head, client => {
    client.on('message', raw => {
      const frame = JSON.parse(raw)
      assert.equal(frame.type, 'response.create')
      assert.equal(typeof frame.client_metadata?.['x-codex-ws-stream-request-start-ms'], 'string')
      assert.equal(frame.stream, true)
      const metadata = frame.client_metadata
      assert.equal(metadata.session_id, req.headers['session-id'])
      assert.equal(metadata.thread_id, req.headers['thread-id'])
      assert.equal(req.headers['x-client-request-id'], metadata.thread_id)
      assert.equal(metadata['x-codex-window-id'], metadata.thread_id + ':0')
      const info = JSON.parse(metadata['x-codex-turn-metadata'])
      assert.equal(info.turn_id, metadata.turn_id)
      assert.equal(info.request_kind, frame.generate === false ? 'prewarm' : 'turn')
      if (frame.generate !== false) assert.equal(metadata.root_turn_id, metadata.turn_id)
      if (frame.generate === false) {
        assert.ok(!raw.toString().includes('CHECK_LOCAL_ONLY'))
        record('warm')
        if (scenario === 'disconnect') return client.terminate()
        client.send(JSON.stringify(completed('resp_warm', [])))
        return
      }
      assert.ok(raw.toString().includes('CHECK_LOCAL_ONLY'))
      record(frame.previous_response_id === 'resp_warm' ? 'delta' : 'full')
      if (scenario === 'disconnect') return client.terminate()
      if (scenario === 'lost-once' && handshakes === 1) { client.terminate(); return }
      if (scenario === 'close-size') { client.close(1009); return }
      if (handshakes === 1 && (scenario === 'lost-id' || scenario === 'expired')) {
        const code = scenario === 'lost-id' ? 'previous_response_not_found' : 'websocket_connection_limit_reached'
        client.send(JSON.stringify({ type: 'error', status: 400, error: { code }, headers: { 'retry-after-ms': '2' } }))
        return
      }
      for (const event of answer) client.send(JSON.stringify(event))
    })
  })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const baseURL = `http://127.0.0.1:${server.address().port}/v1`
const prompt = 'CHECK_LOCAL_ONLY. Reply OK without tools.'
const flags = ['model_provider="local_parity"', 'model_providers.local_parity.name="Local parity"',
  `model_providers.local_parity.base_url="${baseURL}"`, 'model_providers.local_parity.wire_api="responses"',
  'model_providers.local_parity.supports_websockets=true', 'model_providers.local_parity.stream_max_retries=2',
  'model_providers.local_parity.request_max_retries=0', 'analytics.enabled=false', 'feedback.enabled=false']
async function codex() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ws-reference-'))
  try {
    const run = execute('codex', ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--skip-git-repo-check', '--color', 'never', '-s', 'read-only', '-m', 'gpt-5.4',
      ...flags.flatMap(value => ['-c', value]), prompt], { cwd: dir, timeout: 15000,
      env: { PATH: process.env.PATH, HOME: dir, CODEX_HOME: dir, TMPDIR: dir, NO_PROXY: '127.0.0.1', CI: 'true', RUST_LOG: 'off' } })
    run.child.stdin.end()
    const { stdout } = await run
    assert.match(stdout, /OK/)
  } finally {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true })
  }
}
async function plugin() {
  const sockets = mountSocketPool()
  try {
    const settings = { ...resolveSettings({ baseURL, apiKey: 'local-fixture', streamMaxRetries: 2 }), socketPool: sockets.pool }
    const response = await Array.fromAsync(runTransport(settings, 'auto', { sessionId: 'local', provider: 'test',
      requestId: 'offline', signal: AbortSignal.timeout(10000), body: { model: 'gpt-5.4', prompt_cache_key: 'local',
        input: [{ role: 'developer', content: 'Local test' }, { role: 'user', content: prompt }] } }))
    assert.equal(response.at(-1)?.response.id, 'resp_test')
  } finally { sockets.dispose() }
}
const fixtures = {
  normal: ['WS:101', 'warm', 'delta'],
  once: ['WS:503', 'WS:101', 'full'],
  426: ['WS:426', 'SSE'],
  503: ['WS:503', 'WS:503', 'WS:503', 'WS:503', 'SSE'],
  disconnect: ['WS:101', 'warm', 'WS:101', 'full', 'WS:101', 'full', 'WS:101', 'full', 'SSE'],
  'lost-once': ['WS:101', 'warm', 'delta', 'WS:101', 'full'],
  'close-size': ['WS:101', 'warm', 'delta', 'SSE'],
  'lost-id': ['WS:101', 'warm', 'delta', 'WS:101', 'full'],
  expired: ['WS:101', 'warm', 'delta', 'WS:101', 'full'],
  limit: ['WS:101', 'SSE'],
}
async function trace(fn) {
  traces.length = handshakes = 0
  await fn()
  return [...traces]
}
try {
  if (reference) console.log((await execute('codex', ['--version'])).stdout.trim())
  for (const [name, expected] of Object.entries(fixtures)) {
    scenario = name
    const actual = await trace(plugin)
    if (reference) assert.deepEqual(actual, await trace(codex), name + ' vs Codex CLI')
    assert.deepEqual(actual, expected, name)
    console.log(name, actual.join(' -> '))
  }
} finally {
  for (const client of ws.clients) client.terminate()
  ws.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
