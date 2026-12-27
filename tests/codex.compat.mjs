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
import { mountSocketPool, prewarmSession, runTransport } from '../src/features/transport.ts'
import { buildCreateBody } from '../src/features/responses.ts'
import { remoteSummary } from '../src/features/compact.ts'
import { interceptedStream } from '../src/features/stream.ts'
import { promptCacheKey } from '../src/features/routing.ts'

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
const multi = ['partial', 'interrupted', 'messages']
function replyItems(id, text, phase) {
  const item = { ...output, id, phase, content: [{ type: 'output_text', text, annotations: [] }] }
  return [{ type: 'response.output_item.added', item: { ...item, status: 'in_progress', content: [] } },
    ...Array.from(text, delta => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.output_item.done', item }]
}
function segment(client, frame, info) {
  compactTurn ??= info.turn_id
  assert.equal(info.turn_id, compactTurn)
  const follow = frame.previous_response_id === 'stage'
  if (follow) assert.deepEqual(frame.input, [])
  else assert.ok(JSON.stringify(frame.input).includes('CHECK_LOCAL_ONLY'))
  record(follow ? 'empty-suffix' : frame.previous_response_id === 'resp_warm' ? 'delta' : 'full')
  const resume = !follow && scenario !== 'messages'
  const id = resume ? 'stage' : 'resp_test'
  const events = [{ type: 'response.created', response: { id } }]
  if (!follow) events.push(...replyItems('a', 'stage', resume ? 'partial_answer' : 'commentary'))
  if (!resume) events.push(...replyItems('b', 'OK', 'final_answer'))
  const usage = { input_tokens: 10, output_tokens: 2, total_tokens: 12 }
  events.push(resume && scenario === 'interrupted' ? { type: 'response.incomplete',
    response: { id, usage, status: 'incomplete', incomplete_details: { reason: 'interrupted' } } }
    : { type: 'response.completed', response: { id, usage, status: 'completed', end_turn: !resume } })
  for (const event of events) client.send(JSON.stringify(event))
}

// Codex 0.180.0 core/tests/suite/compact_remote.rs: mid-turn V2 on one WS.
// Return a different routing header at every step: only the first one should stick.
const routeHeader = 'x-codex-turn-state'
const checkpoint = { type: 'compaction', encrypted_content: 'LOCAL_CHECKPOINT' }
const toolCall = i => ({ type: 'function_call', id: 'fc_' + i, call_id: 'call_' + i,
  name: 'nonexistent_local_parity_dummy', arguments: '{}', status: 'completed' })
let compactTurn
function compactFrame(client, frame, info) {
  const n = traces.length - (traces[1] === 'warm' ? 2 : 1) // an arriving turn may skip speculative prewarm
  assert.ok(n >= 0 && n < 4, JSON.stringify({ traces, n, kind: info.request_kind, window: info.window_number,
    previous: frame.previous_response_id, input: frame.input.map(item => item.type) }))
  const metadata = frame.client_metadata
  compactTurn ??= metadata.turn_id
  assert.ok(compactTurn)
  assert.equal(metadata.turn_id, compactTurn)
  assert.equal(metadata.root_turn_id, compactTurn)
  assert.equal(info.window_number, n < 2 ? 0 : 1)
  assert.equal(metadata['x-codex-window-id'], metadata.thread_id + ':' + info.window_number)
  assert.equal(frame.prompt_cache_key, metadata.thread_id)
  assert.equal(frame.input.some(item => item.type === 'compaction'), n === 2)
  if (n === 1) {
    assert.deepEqual(frame.input.map(item => item.type), ['function_call_output', 'compaction_trigger'])
    assert.deepEqual(info.compaction, { trigger: 'auto', reason: 'context_limit',
      implementation: 'responses_compaction_v2', phase: 'mid_turn', strategy: 'memento' })
  }
  record([info.request_kind, info.window_number, metadata[routeHeader] ?? '-', frame.previous_response_id ?? 'full'].join(':'))
  const id = 'resp_' + n
  const item = [toolCall(1), checkpoint, toolCall(2), output][n]
  const done = completed(id, [item])
  const input = n === 0 ? 96000 : 80
  done.response.usage = { input_tokens: input, output_tokens: 20, total_tokens: input + 20,
    input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } }
  for (const event of [{ type: 'response.metadata', headers: { [routeHeader]: 'route-' + n } },
    { type: 'response.created', response: { id, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', item, output_index: 0 }, done]) client.send(JSON.stringify(event))
}
let scenario, handshakes, posts, restoredAt
function checkHeaders(headers) {
  assert.ok(headers['thread-id'])
  assert.equal(headers['x-client-request-id'], headers['thread-id'])
  assert.equal(headers['x-codex-window-id'], headers['thread-id'] + ':0')
}
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  assert.equal(body.stream, true)
  assert.deepEqual(Object.keys(body).slice(0, 2), ['model', 'stream'])
  assert.equal(body.previous_response_id, undefined)
  assert.equal(body.generate, undefined)
  assert.ok(raw.includes('CHECK_LOCAL_ONLY'))
  checkHeaders(req.headers)
  assert.equal(body.prompt_cache_key, req.headers['session-id'])
  if (scenario === 'offline') assert.ok(performance.now() - restoredAt >= 4700, 'wait for first 5s network delay')
  if (scenario === 'http-retry' && ++posts < 3) {
    record('SSE:503')
    return res.writeHead(503, { 'retry-after': '0' }).end()
  }
  record('SSE')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(answer.map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''))
})
ws.on('headers', list => {
  if (scenario === 'limit') list.push('x-codex-websocket-max-message-bytes: 4')
})
server.on('upgrade', (req, socket, head) => {
  assert.equal(req.url, '/v1/responses')
  checkHeaders(req.headers)
  assert.equal(req.headers['openai-beta'], 'responses_websockets=2026-02-06')
  handshakes++
  const upgrade = scenario === '426' || scenario === 'http-retry'
  if (upgrade || scenario === '503' || (scenario === 'once' && handshakes === 1)) {
    const status = upgrade ? 426 : 503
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
      assert.deepEqual(Object.keys(frame).slice(0, 3), ['type', 'model', 'stream'])
      const metadata = frame.client_metadata
      assert.equal(metadata.session_id, req.headers['session-id'])
      assert.equal(metadata.thread_id, req.headers['thread-id'])
      assert.equal(req.headers['x-client-request-id'], metadata.thread_id)
      const info = JSON.parse(metadata['x-codex-turn-metadata'])
      assert.equal(info.turn_id, metadata.turn_id)
      if (scenario === 'compact' && frame.generate !== false) return compactFrame(client, frame, info)
      assert.equal(metadata['x-codex-window-id'], metadata.thread_id + ':0')
      assert.equal(info.request_kind, frame.generate === false ? 'prewarm' : 'turn')
      if (frame.generate !== false) assert.equal(metadata.root_turn_id, metadata.turn_id)
      if (frame.generate === false) {
        assert.ok(!raw.toString().includes('CHECK_LOCAL_ONLY'))
        record('warm')
        if (scenario === 'disconnect') return client.terminate()
        client.send(JSON.stringify(completed('resp_warm', [])))
        return
      }
      if (multi.includes(scenario)) return segment(client, frame, info)
      assert.ok(raw.toString().includes('CHECK_LOCAL_ONLY'))
      record(frame.previous_response_id === 'resp_warm' ? 'delta' : 'full')
      if (scenario === 'disconnect') return client.terminate()
      if (scenario === 'lost-once' && handshakes === 1) { client.terminate(); return }
      if (scenario === 'close-size') { client.close(1009); return }
      if (handshakes === 1 && ((scenario === 'lost-id' && frame.previous_response_id) || scenario === 'expired')) {
        const code = scenario === 'lost-id' ? 'previous_response_not_found' : 'websocket_connection_limit_reached'
        client.send(JSON.stringify({ type: 'error', status: 400, error: { code }, headers: { 'retry-after': '0' } }))
        return
      }
      for (const event of answer) client.send(JSON.stringify(event))
    })
  })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
const baseURL = `http://127.0.0.1:${port}/v1`
// Refuse the upgrade and initial HTTP connection at the TCP layer. Re-enable
// the loopback endpoint only after the client reports the network-wait branch.
function restore() {
  if (scenario !== 'offline' || restoredAt !== undefined) return
  restoredAt = performance.now()
  record('wait')
  server.listen(port, '127.0.0.1')
}
const prompt = 'CHECK_LOCAL_ONLY. Reply OK without tools.'
const flags = ['model_provider="local_parity"', 'model_providers.local_parity.name="Local parity"',
  `model_providers.local_parity.base_url="${baseURL}"`, 'model_providers.local_parity.wire_api="responses"',
  'model_providers.local_parity.supports_websockets=true', 'model_providers.local_parity.stream_max_retries=2',
  'analytics.enabled=false', 'feedback.enabled=false']
async function codex() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-ws-reference-'))
  const params = scenario === 'compact' ? [...flags, 'model_providers.local_parity.capabilities.remote_compaction="v2"',
    'model_context_window=400000', 'model_auto_compact_token_limit=75000'] : flags
  try {
    const run = execute('codex', ['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--skip-git-repo-check', '--color', 'never', '-s', 'read-only', '-m', scenario === 'compact' ? 'gpt-6.3-astra' : 'gpt-5.4',
      ...params.flatMap(value => ['-c', value]), '-c', `model_providers.local_parity.request_max_retries=${requestRetries()}`,
      prompt], { cwd: dir, timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, CODEX_HOME: dir, TMPDIR: dir, NO_PROXY: '127.0.0.1', CI: 'true', RUST_LOG: 'off' } })
    let events = ''
    run.child.stdout.on('data', chunk => {
      events += chunk
      if (events.includes('waiting for network')) restore()
    })
    run.child.stdin.end()
    const { stdout } = await run
    assert.match(stdout, /"text":"OK"/)
  } finally {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    await rm(dir, { recursive: true, force: true })
  }
}
const requestRetries = () => scenario === 'http-retry' ? 2 : 0
async function compactPlugin(settings) {
  const turn = 'local:12'
  const base = { sessionId: 'local', provider: 'test', model: 'gpt-6.3-astra', signal: AbortSignal.timeout(15000) }
  const text = text => [{ type: 'text', text }]
  const system = { role: 'system', content: text('Stable prefix') }
  const initial = buildCreateBody(settings, { ...base, messages: [system] }, { transport: 'auto' })
  await prewarmSession(settings, { ...base, ...initial })
  const messages = [system, { role: 'user', id: 'u', source: { kind: 'user' }, content: text(prompt) }]
  const step = async i => {
    const response = await Array.fromAsync(interceptedStream({ ...base, messages },
      async () => ({ settings, transport: 'auto' }), {}, undefined, undefined, turn))
    if (!i) return assert.equal(response.at(-1).reason.kind, 'stop')
    const { name, call_id: id } = toolCall(i)
    messages.push({ role: 'assistant', content: [{ type: 'tool-call', name, id, arguments: '{}' }] },
      { role: 'tool', toolCallId: id, content: text('No such tool') })
  }
  await step(1)
  const result = await remoteSummary(settings, { ...base, messages, purpose: 'compaction' }, {}, undefined, turn)
  messages.splice(1, messages.length - 1, { role: 'user', source: { kind: 'compact-checkpoint' }, content: result.summary })
  await step(2)
  await step()
}
async function plugin(prewarm = false) {
  const sockets = mountSocketPool()
  try {
    const settings = { ...resolveSettings({ baseURL, transport: 'auto', apiKey: 'local-fixture', prewarm, streamMaxRetries: 2, requestMaxRetries: requestRetries() }), socketPool: sockets.pool }
    if (scenario === 'compact') return await compactPlugin({ ...settings, transport: 'auto' })
    if (multi.includes(scenario)) {
      const base = { sessionId: 'local', provider: 'test', model: 'gpt-5.4', signal: AbortSignal.timeout(15000) }
      const messages = [{ role: 'system', content: [{ type: 'text', text: 'prefix' }] }]
      await prewarmSession(settings, { ...base, ...buildCreateBody(settings, { ...base, messages }, { transport: 'auto' }) })
      messages.push({ role: 'user', content: [{ type: 'text', text: prompt }] })
      const chunks = await Array.fromAsync(interceptedStream({ ...base, messages },
        async () => ({ settings, transport: 'auto' }), {}, undefined, undefined, 'turn'))
      assert.equal(chunks.at(-1).reason.kind, 'stop', JSON.stringify(chunks.at(-1)))
      assert.equal(chunks.filter(c => c.type === 'finish').length, 1)
      assert.deepEqual(chunks.filter(c => c.type === 'text-delta').map(c => c.text), [...'stageOK'])
      assert.deepEqual(chunks.filter(c => c.type === 'usage').map(c => c.usage.totalTokens), [scenario === 'messages' ? 12 : 24])
      return
    }
    const startup = { sessionId: 'local', provider: 'test', requestId: 'offline', signal: AbortSignal.timeout(15000),
      body: { model: 'gpt-5.4', prompt_cache_key: promptCacheKey('local', undefined, 'test'),
        input: [{ role: 'developer', content: 'Local test' }] } }
    await prewarmSession(settings, startup)
    const response = await Array.fromAsync(runTransport(settings, 'auto', { ...startup,
      onRecovery: status => { if (status?.kind === 'network') restore() },
      body: { ...startup.body, input: [...startup.body.input, { role: 'user', content: prompt }] } }))
    assert.equal(response.at(-1)?.response.id, 'resp_test')
  } finally { sockets.dispose() }
}
// The startup worker can prewarm before the first user turn, or cede the socket to it.
// Verify both separately against fixed expectations, then compare the matching full trace.
const cold = {
  partial: ['WS:101', 'full', 'empty-suffix'],
  interrupted: ['WS:101', 'full', 'empty-suffix'],
  messages: ['WS:101', 'full'],
  compact: ['WS:101', 'turn:0:-:full', 'compaction:0:route-0:resp_0', 'turn:1:route-0:full', 'turn:1:route-0:resp_2'],
  normal: ['WS:101', 'full'],
  disconnect: ['WS:101', 'full', 'WS:101', 'full', 'WS:101', 'full', 'SSE'],
  'lost-once': ['WS:101', 'full', 'WS:101', 'full'],
  'close-size': ['WS:101', 'full', 'SSE'],
  'lost-id': ['WS:101', 'full'],
  expired: ['WS:101', 'full', 'WS:101', 'full'],
}
const fixtures = {
  partial: ['WS:101', 'warm', 'delta', 'empty-suffix'],
  interrupted: ['WS:101', 'warm', 'delta', 'empty-suffix'],
  messages: ['WS:101', 'warm', 'delta'],
  compact: ['WS:101', 'warm', 'turn:0:-:resp_warm', 'compaction:0:route-0:resp_0', 'turn:1:route-0:full', 'turn:1:route-0:resp_2'],
  offline: ['wait', 'SSE'],
  'http-retry': ['WS:426', 'SSE:503', 'SSE:503', 'SSE'],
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
  traces.length = handshakes = posts = 0
  compactTurn = undefined
  restoredAt = undefined
  if (scenario === 'offline') {
    server.close()
    await once(server, 'close')
  }
  await fn()
  return [...traces]
}
try {
  if (reference) console.log((await execute('codex', ['--version'])).stdout.trim())
  for (const [name, expected] of Object.entries(fixtures)) {
    scenario = name
    if (process.env.CODEX_CASES && !process.env.CODEX_CASES.split(',').includes(name)) continue
    const immediate = await trace(plugin)
    assert.deepEqual(immediate, cold[name] ?? expected, name + ' ready input')
    const warmed = cold[name] ? await trace(() => plugin(true)) : immediate
    assert.deepEqual(warmed, expected, name + ' prewarmed')
    const observed = reference ? await trace(codex) : immediate
    assert.deepEqual(observed.includes('warm') ? warmed : immediate, observed, name + ' vs Codex CLI')
    console.log(name, observed.join(' -> '))
  }
} finally {
  for (const client of ws.clients) client.terminate()
  ws.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
