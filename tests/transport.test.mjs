import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, afterEach } from 'node:test'
import { replayEnvelope } from '../src/features/replay.ts'
import { closeIdleSockets, closeSession, mountSocketPool, prewarmSession, runTransport, sseEvents } from '../src/features/transport.ts'
import { remoteSummary } from '../src/features/compact.ts'
import { buildCreateBody, projectOptions, promptCacheKey } from '../src/features/responses.ts'
import { interceptedStream } from '../src/features/stream.ts'
import { resolveSettings } from '../src/host/config.ts'
import { prepareStartup } from '../src/host/prewarm.ts'

const settings = { ...resolveSettings({ baseURL: 'https://relay.invalid/v1', apiKey: 'test-only', transport: 'auto' }),
  fast: 'disabled', connectTimeoutMs: 80, streamIdleTimeoutMs: 100 }
const req = { sessionId: 'same', requestId: 'r', provider: 'a', body: { input: [{ role: 'user', content: 'A' }] } }
const options = { provider: 'a', model: 'custom', sessionId: 'same', messages: [{ role: 'user', content: [{ type: 'text', text: 'A' }] }] }
const thread = promptCacheKey(req.sessionId, undefined, req.provider)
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
    close(code) {
      this.readyState = 3
      this.dispatchEvent(Object.assign(new Event('close'), { code }))
    }
  }
}
afterEach(() => {
  closeIdleSockets()
  globalThis.WebSocket = oldWs
  globalThis.fetch = oldFetch
  connections.length = sent.length = scripts.length = 0
})

const pooled = (mount, request = req, overrides = {}) => Array.fromAsync(runTransport(
  { ...settings, ...overrides, socketPool: mount.pool }, 'websocket',
  { ...request, body: { ...request.body, prompt_cache_key: request.sessionId } },
))

test('switching Lite metadata discards only the affected WS continuation', async () => {
  install(deliver(snapshot('one', 'hi')), deliver(snapshot('two', 'hi')), deliver(snapshot('three', 'ok')), deliver(snapshot('four', 'ok')))
  await run({ ...req, responsesLite: true })
  await run({ ...req, sessionId: 'sibling', responsesLite: true })
  await run(extend('one', 'hi'))
  assert.notEqual(sent[2].socket, sent[0].socket)
  assert.equal(sent[2].body.previous_response_id, undefined)
  await run({ ...extend('two', 'hi'), sessionId: 'sibling', responsesLite: true })
  assert.equal(sent[3].socket, sent[1].socket)
  assert.equal(sent[3].body.previous_response_id, 'two')
})

test('after 74 minutes a healthy WS keeps its continuation and a disposed client cannot retain it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const mount = mountSocketPool()
  install(deliver(snapshot('old', 'hello')), deliver(snapshot('next', 'ok')), deliver(snapshot('fresh', 'ok')))
  await pooled(mount)
  t.mock.timers.tick(74 * 60_000)
  await pooled(mount, extend('old', 'hello'))
  assert.equal(connections.length, 1)
  assert.equal(sent[1].body.previous_response_id, 'old')
  closeSession(mount.pool, req.sessionId)
  assert.equal(connections[0].readyState, 3)
  await pooled(mount, extend('old', 'hello'))
  assert.equal(connections.length, 2)
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.equal(sent[2].socket.headers['thread-id'], sent[0].socket.headers['thread-id'])
  mount.dispose()
})

test('hot reinstall transfers only eligible idle leases once and resumes ordinary conversation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const root = {}
  const original = mountSocketPool(root)
  install(deliver(snapshot('chat', 'answer')), deliver(snapshot('title', 'other')), deliver(snapshot('new', 'reply')))
  await pooled(original)
  await pooled(original, { ...req, purpose: 'title' })
  t.mock.timers.tick(4 * 60_000)
  assert.equal(connections[0].readyState, 1, 'a short reading break should not close the chat connection')
  original.dispose()
  assert.equal(connections[1].readyState, 3)
  assert.equal(mountSocketPool({}).pool.idle.size, 0, 'another Cordis root cannot pick it up')
  const second = mountSocketPool(root)
  assert.equal(original.pool.idle.size, 0)
  assert.equal(mountSocketPool(root).pool.idle.size, 0, 'handoff is single-use')
  second.dispose()
  const third = mountSocketPool(root)
  t.mock.timers.tick(16_000)
  await pooled(third, extend('chat', 'answer'))
  assert.equal(sent[2].socket, connections[0])
  assert.equal(sent[2].body.previous_response_id, 'chat')
  third.dispose()
  t.mock.timers.tick(15_001)
  assert.equal(connections[0].readyState, 3, 'permanent unload expires in bounded time')
  assert.equal(mountSocketPool(root).pool.idle.size, 0)
})

test('reloading cannot revive a closed connection or cross endpoint and credential changes', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  for (const variant of ['close', 'key', 'url', 'source', 'provider', 'session', 'timeout']) {
    const root = {}
    const original = mountSocketPool(root)
    install(deliver(snapshot('chat', 'answer')), deliver(snapshot('other', 'reply')))
    await pooled(original)
    const first = sent.at(-1).socket
    original.dispose()
    if (variant === 'close') first.close()
    if (variant === 'timeout') t.mock.timers.tick(15_001)
    const replacement = mountSocketPool(root)
    const overrides = {}
    const next = extend('chat', 'answer')
    if (variant === 'key') overrides.apiKey = 'rotated'
    if (variant === 'url') overrides.wsUrl = 'wss://other.invalid/v1/responses'
    if (variant === 'source') overrides.source = 'dsh'
    if (variant === 'provider') next.provider = 'other'
    if (variant === 'session') next.sessionId = 'fork'
    await pooled(replacement, next, overrides)
    assert.notEqual(sent.at(-1).socket, first, variant)
    assert.equal(sent.at(-1).body.previous_response_id, undefined, variant)
    closeIdleSockets(undefined, replacement.pool)
    replacement.dispose()
  }
})

test('an in-flight response cannot enter the handoff after disposal', async () => {
  const root = {}
  const original = mountSocketPool(root)
  let active
  install(socket => { active = socket }, deliver(snapshot('after', 'new')))
  const pending = pooled(original)
  await new Promise(setImmediate)
  original.dispose()
  const next = mountSocketPool(root)
  active.message(snapshot('before', 'old'))
  await pending
  assert.equal(active.readyState, 3)
  assert.equal(original.pool.idle.size, 0)
  await pooled(next, extend('before', 'old'))
  assert.equal(sent.at(-1).body.previous_response_id, undefined)
  closeIdleSockets(undefined, next.pool)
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
  assert.equal(sent[3].body.stream, true)
  for (const field of ['background', 'previous_response_id']) assert.ok(!(field in sent[3].body))
  await run({ ...next, purpose: 'compaction' })
  assert.equal(sent[4].body.previous_response_id, undefined)
  assert.equal(connections.length, 4)
})

const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
const compacted = { type: 'response.completed', response: { id: 'compact', output: [checkpoint] } }
function compactPayload({ client_metadata, ...payload }) {
  const meta = JSON.parse(client_metadata['x-codex-turn-metadata'])
  assert.equal(payload.stream, true)
  assert.equal(meta.request_kind, 'compaction')
  assert.equal(meta.compaction.implementation, 'responses_compaction_v2')
  return payload
}

test('fixed WS without prompt caching keeps the live turn across compaction and a reconnect', async () => {
  const config = { ...settings, transport: 'websocket' }
  const projection = { profile: { cacheRetention: 'none' } }
  const metadata = state => ({ type: 'codex.response.metadata', headers: { 'x-codex-turn-state': state } })
  install(deliver(metadata('first'), snapshot('before', 'ok')), deliver(metadata('second'), compacted),
    deliver(snapshot('after', 'done')), deliver(snapshot('new', 'new')))
  const generate = (messages, key) => Array.fromAsync(interceptedStream({ ...options, messages },
    async () => ({ settings: config, transport: config.transport }), projection, undefined, undefined, key))
  await generate(options.messages, 't1')
  const { summary } = await remoteSummary(config, { ...options, purpose: 'compaction' }, projection, undefined, 't1')
  connections[0].close()
  const window = [{ role: 'user', source: { kind: 'compact-checkpoint' }, content: summary }]
  await generate(window, 't1')
  await generate(window, 't2')
  assert.equal(connections.length, 2)
  assert.ok(sent.every(({ body }) => !body.prompt_cache_key && !body.previous_response_id))
  const meta = sent.map(({ body }) => body.client_metadata)
  assert.deepEqual(meta.map(m => m['x-codex-turn-state']), [undefined, 'first', 'first', undefined])
  assert.deepEqual(meta.map(m => m['x-codex-window-id']), [0, 0, 1, 1].map(n => `${thread}:${n}`))
  assert.equal(new Set(meta.slice(0, 3).map(m => m.turn_id)).size, 1)
  assert.notEqual(meta[2].turn_id, meta[3].turn_id)
})

test('V2 sends the original prefix untouched but retains only user turns across repeated DSH reinjection', async () => {
  const config = { ...settings, transport: 'websocket' }
  const user = (text, kind = 'user') => ({ role: 'user', source: { kind }, content: [{ type: 'text', text }] })
  const history = { role: 'assistant', content: [{ type: 'text', text: 'history'.repeat(500) }] }
  const injected = ['agent-instructions', 'runtime-context', 'skill-catalog', 'time-context']
  const system = { role: 'system', content: [{ type: 'text', text: 'unchanged instructions' }] }
  const task = user('<system-reminder>literal user message</system-reminder>')
  const before = [system, task, ...injected.map(kind => user('old ' + kind, kind)), history, user('continue')]
  const summary = messages => remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {})
  const generate = messages => Array.fromAsync(interceptedStream({ ...options, messages }, async () => ({ settings: config, transport: 'websocket' }), {}))
  const saved = result => ({ role: 'user', source: { kind: 'compact-checkpoint' }, content: JSON.parse(JSON.stringify(result.summary)) })
  const read = item => item.type === 'compaction' ? 'checkpoint' : item.content[0].text
  install(deliver(compacted), deliver(snapshot('new', 'ok')), deliver(snapshot('next', 'done')), deliver(compacted))
  const result = await summary(before)
  const expected = buildCreateBody(config, { ...options, messages: before }, { transport: 'websocket' }).body
  assert.deepEqual(sent[0].body.input, [...expected.input, { type: 'compaction_trigger' }])
  assert.deepEqual(result.summary[0].codexWs.output.map(read), [task.content[0].text, 'continue', 'checkpoint'])
  assert.equal(result.summary[0].text, task.content[0].text + '\ncontinue')
  const updates = injected.map(kind => user('new ' + kind, kind))
  const window = [system, saved(result), user('tail'), ...updates]
  const first = await generate(window)
  assert.equal(first.at(-1).replayState.response.codexWsPath, 'ws-reused')
  assert.deepEqual(sent[1].body.input.map(read), ['unchanged instructions', task.content[0].text, 'continue', 'checkpoint', 'tail', ...injected.map(k => 'new ' + k)])
  assert.equal(sent[1].body.previous_response_id, undefined)
  const more = [...window, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }, user('next')]
  const next = await generate(more)
  assert.equal(next.at(-1).replayState.response.codexWsPath, 'ws-delta')
  assert.equal(sent[2].body.previous_response_id, 'new')
  assert.deepEqual(sent[2].body.input.map(read), ['next'])
  const again = await summary([...more, history])
  assert.deepEqual(again.summary[0].codexWs.output.map(read), [task.content[0].text, 'continue', 'tail', 'next', 'checkpoint'])
  assert.ok(sent.every(({ body }) => body.prompt_cache_key === thread))
  assert.ok(sent.every(({ body }) => !JSON.stringify(body).includes('codexWs')))
})

test('recompaction preserves legacy wire history without promoting its unattributed reminders into a new user prefix', async () => {
  const config = { ...settings, transport: 'websocket' }
  const task = options.messages[0]
  const messages = [task, { role: 'assistant', content: [{ type: 'text', text: 'work'.repeat(500) }] }]
  const compact = messages => remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {})
  install(deliver(compacted), deliver(compacted))
  const first = await compact(messages)
  const data = first.summary[0].codexWs
  delete data.userPrefixOnly
  delete data.requestPath
  data.output[0].content[0].text = 'legacy runtime context'
  const legacy = { role: 'user', source: { kind: 'compact-checkpoint' }, content: first.summary }
  const second = await compact([legacy, ...messages])
  assert.deepEqual(sent[1].body.input.slice(0, 2), data.output)
  assert.equal(second.summary[0].text, 'A')
})

test('standalone compact keeps the chat prefix and cache route without duplicating the protected system head', async () => {
  const config = { ...settings, responsesLite: true, fast: 'fast', transport: 'sse' }
  const chat = { ...options, sessionId: 'thread/one', reasoningEffort: 'high', maxTokens: 4096, temperature: 0.1,
    tools: [{ name: 'lookup', description: 'stable tool' }],
    messages: [{ role: 'system', content: [{ type: 'text', text: 'stable header' }] }, ...options.messages] }
  for (const retention of ['default', 'none']) {
    const profile = { cacheRetention: retention }
    const { body } = buildCreateBody(config, chat, { transport: 'sse', profile })
    const standard = buildCreateBody({ ...config, standardResponses: true }, chat, { transport: 'sse', profile }).body
    const requests = []
    const window = [body.input[2], checkpoint, { type: 'message', role: 'developer', content: 'retained update' }]
    globalThis.fetch = async (url, init) => {
      requests.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      if (requests.length === 1) return Response.json({ error: { message: 'unsupported compaction_trigger' } }, { status: 400 })
      return Response.json({ output: [{ ...standard.input[0], id: 'returned' }, ...window],
        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 92 }, output_tokens: 2 } })
    }
    const { summary, usage } = await remoteSummary(config, { ...chat, purpose: 'compaction' }, { profile })
    assert.equal(requests.length, 2)
    const [v2, standalone] = requests
    assert.equal(standalone.url, config.sseUrl + '/compact')
    for (const request of requests) {
      assert.equal(request.headers['session-id'], promptCacheKey(chat.sessionId, undefined, chat.provider))
      assert.equal(request.headers['thread-id'], request.headers['session-id'])
      assert.equal(request.headers['x-client-request-id'], request.headers['session-id'])
      assert.equal(request.body.prompt_cache_key, body.prompt_cache_key)
      assert.equal(request.body.service_tier, body.service_tier)
    }
    assert.deepEqual(v2.body.tools, body.tools)
    assert.deepEqual(v2.body.reasoning, body.reasoning)
    assert.deepEqual(v2.body.input, [...body.input, { type: 'compaction_trigger' }])
    assert.deepEqual(standalone.body.tools, standard.tools)
    assert.deepEqual(standalone.body.reasoning, standard.reasoning)
    assert.deepEqual(standalone.body.input, standard.input)
    for (const key of ['instructions', 'stream', 'previous_response_id', 'store', 'include', 'max_output_tokens', 'temperature']) {
      assert.ok(!(key in standalone.body), key)
    }
    assert.equal(usage.cacheReadTokens, 92)
    assert.equal(summary[0].codexWs.requestPath, 'compact')
    const saved = { role: 'user', source: { kind: 'compact-checkpoint' }, content: JSON.parse(JSON.stringify(summary)) }
    const next = buildCreateBody(config, { ...chat, messages: [chat.messages[0], saved] }, { transport: 'sse', profile })
    assert.deepEqual(next.body.input, [body.input[0], body.input[1], ...window])
  }
})

test('cache opt-out and re-enable cannot inherit a stale WS handshake', async () => {
  const config = { ...settings, transport: 'websocket' }
  const generate = profile => Array.fromAsync(interceptedStream(options, async () => ({ settings: config, transport: 'websocket' }), { profile }))
  install(deliver(snapshot('none', 'ok')), deliver(snapshot('warm', 'ok')), deliver(compacted), deliver(snapshot('none2', 'ok')))
  await generate({ cacheRetention: 'none' })
  await generate({})
  await remoteSummary(config, { ...options, purpose: 'compaction' }, {})
  await generate({ cacheRetention: 'none' })
  assert.equal(connections.length, 2)
  assert.equal(sent[2].socket, sent[1].socket)
  assert.equal(sent[3].socket, sent[0].socket)
  for (const { socket } of sent) assert.equal(socket.headers['session-id'], thread)
  assert.deepEqual(sent.map(({ body }) => body.prompt_cache_key), [undefined, thread, thread, undefined])
})

test('late rate limits preserve the warm socket but stray response frames retire it', async () => {
  const config = { ...settings, transport: 'websocket' }
  const quota = { type: 'codex.rate_limits' }
  install(deliver(snapshot('warm', 'ok'), quota), deliver(compacted))
  await run({ ...req, ...buildCreateBody(config, options, { transport: 'websocket' }) })
  connections[0].message({ type: 'rate_limits.updated' })
  const messages = [...options.messages, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]
  const result = await remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {})
  assert.equal(connections.length, 1)
  assert.equal(sent[1].body.previous_response_id, 'warm')
  assert.equal(result.summary[0].codexWs.requestPath, 'ws-delta')
  connections[0].message(snapshot('unexpected', 'late'))
  assert.equal(connections[0].readyState, 3)
})

test('V2 reports event-level hits and distinguishes an explicit zero from missing usage', async () => {
  const config = { ...settings, transport: 'websocket' }
  for (const cached of [91, 0, undefined]) {
    const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: cached }, output_tokens: 2 }
    install(deliver({ ...compacted, usage }))
    const result = await remoteSummary(config, { ...options, purpose: 'compaction' }, {})
    assert.equal(result.usage?.cacheReadTokens, cached)
    assert.equal(result.usage?.inputTokens, 100 - (cached ?? 0))
    assert.equal(result.summary[0].codexWs.requestPath, cached === 91 ? 'ws-new' : 'ws-reused')
  }
})

test('a failed trigger with partial output in its terminal snapshot cannot run compact twice', async () => {
  const config = { ...settings, transport: 'sse' }
  const failed = { type: 'response.failed', response: { error: { message: 'unsupported compaction_trigger' }, output: [checkpoint] } }
  let requests = 0
  globalThis.fetch = async () => { requests++; return new Response('data: ' + JSON.stringify(failed) + '\n\n') }
  await assert.rejects(remoteSummary(config, { ...options, purpose: 'compaction' }, {}), /unsupported compaction_trigger/)
  assert.equal(requests, 1)
})

test('remote V2 continues the exact conversation prefix, then starts a new window', async () => {
  const config = { ...settings, responsesLite: true, fast: 'fast', transport: 'websocket' }
  const chat = { ...options, sessionId: 'thread/one', reasoningEffort: 'xhigh', tools: [{ name: 'lookup' }] }
  const generate = messages => Array.fromAsync(interceptedStream({ ...chat, messages }, async () => ({ settings: config, transport: config.transport }), {}))
  const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
  install(deliver(snapshot('before', 'ok')), deliver(compacted), deliver(snapshot('after', 'done')), deliver(snapshot('last', 'end')))
  await generate(chat.messages)
  const history = [...chat.messages, assistant('ok')]
  const { summary } = await remoteSummary(config, { ...chat, messages: history, purpose: 'compaction' }, {})
  const window = [{ role: 'user', source: { kind: 'compact-checkpoint' }, content: summary }, ...chat.messages]
  await generate(window)
  await generate([...window, assistant('done'), ...chat.messages])
  assert.equal(connections.length, 1)
  const [before, compact, after, last] = sent.map(x => x.body)
  const key = promptCacheKey(chat.sessionId, undefined, chat.provider)
  assert.equal(connections[0].headers['session-id'], key)
  assert.equal(connections[0].headers['thread-id'], key)
  assert.equal(compact.prompt_cache_key, key)
  const { client_metadata: _cm, ...base } = before
  assert.deepEqual(compactPayload(compact), { ...base, previous_response_id: 'before', input: [{ type: 'compaction_trigger' }] })
  assert.equal(after.previous_response_id, undefined)
  assert.deepEqual(after.input, [before.input[0], ...summary[0].codexWs.output, before.input[1]])
  assert.equal(last.previous_response_id, 'after')
  assert.deepEqual(last.input, [before.input[1]])
})

test('manual V2 verifies the retained answer, retries a lost ID in full and keeps the checkpoint clean', async () => {
  const config = { ...settings, transport: 'websocket' }
  const chat = { ...options, maxTokens: 128000, temperature: 0.2 }
  const output = [
    { type: 'reasoning', summary: [], encrypted_content: 'think' },
    { ...snapshot('prior', 'answer').response.output[0], phase: 'final_answer' },
  ]
  install(deliver({ type: 'response.completed', response: { id: 'prior', output } }),
    deliver({ type: 'error', error: { code: 'previous_response_not_found' } }), deliver(compacted))
  const chunks = await Array.fromAsync(interceptedStream(chat, async () => ({ settings: config, transport: 'websocket' }), {}))
  const answer = { role: 'assistant', source: { kind: 'model', provider: chat.provider, model: chat.model,
    replayState: chunks.at(-1).replayState }, content: chunks.filter(c => c.type === 'block-end').map(c => c.block) }
  const { summary } = await remoteSummary(config, { ...chat, purpose: 'compaction' }, {}, answer)
  assert.equal(summary[0].codexWs.requestPath, 'ws-retry')
  assert.equal(connections.length, 2)
  const [before, delta, replay] = sent.map(x => x.body)
  const { client_metadata: _cm, ...base } = before
  assert.deepEqual(compactPayload(delta), { ...base, previous_response_id: 'prior', input: [{ type: 'compaction_trigger' }] })
  assert.deepEqual(compactPayload(replay), { ...base, input: [...before.input, ...output, { type: 'compaction_trigger' }] })
  assert.deepEqual(summary[0].codexWs.output, [...before.input, checkpoint], 'retain user content, never copy the assistant into the checkpoint')
  const saved = { role: 'user', source: { kind: 'compact-checkpoint' }, content: structuredClone(summary) }
  const restore = tail => buildCreateBody(config, { ...chat, messages: [saved, tail] }, { transport: 'websocket' }).body.input
  assert.deepEqual(restore(answer), [...before.input, checkpoint], 'the final answer is already covered by V2')
  assert.equal(restore({ ...answer, content: [{ type: 'text', text: 'edited' }] }).at(-1).content[0].text, 'edited')
})

test('manual V2 after restart reconstructs the verified conversation without sending a stale ID', async () => {
  const config = { ...settings, responsesLite: true, transport: 'websocket' }
  const chat = { ...options, sessionId: 'resume/one', reasoningEffort: 'high', tools: [{ name: 'lookup' }] }
  const output = [{ type: 'reasoning', summary: [], encrypted_content: 'opaque' },
    { ...snapshot('old', 'answer').response.output[0], phase: 'final_answer' }]
  install(deliver({ type: 'response.completed', response: { id: 'old', output } }))
  const chunks = await Array.fromAsync(interceptedStream(chat, async () => ({ settings: config, transport: 'websocket' }), {}))
  const original = JSON.stringify({ role: 'assistant', source: { kind: 'model', provider: chat.provider, model: chat.model,
    replayState: chunks.at(-1).replayState }, content: chunks.filter(c => c.type === 'block-end').map(c => c.block) })
  const before = sent[0].body
  const trigger = { type: 'compaction_trigger' }
  for (const variant of ['exact', 'changed-key', 'fork', 'tool', 'no-proof', 'wrong-proof', 'changed-answer', 'reasoning', 'response', 'disabled']) {
    closeIdleSockets()
    install(deliver(compacted))
    const answer = JSON.parse(original)
    const selected = { ...chat, purpose: 'compaction' }
    const state = answer.source.replayState
    const current = { ...config }
    if (variant === 'changed-key') current.apiKey = 'new-key'
    if (variant === 'fork') selected.sessionId = 'different'
    if (variant === 'tool') selected.tools = [{ name: 'new-tool' }]
    if (variant === 'no-proof') delete state.response.codexWsBinding
    if (variant === 'wrong-proof') state.response.codexWsBinding = '0'.repeat(64)
    if (variant === 'changed-answer') answer.content.at(-1).text = 'changed'
    if (variant === 'reasoning') state.blocks[0].thinkingSignature = '{}'
    if (variant === 'response') state.response.responseId = 'another'
    const profile = variant === 'disabled' ? { cacheRetention: 'none' } : {}
    const { summary } = await remoteSummary(current, selected, { profile }, answer)
    const { body, socket } = sent.at(-1)
    assert.equal(body.previous_response_id, undefined, variant)
    assert.equal(socket.headers['session-id'], promptCacheKey(selected.sessionId, undefined, selected.provider), variant)
    assert.equal(body.prompt_cache_key, variant === 'disabled' ? undefined : socket.headers['session-id'], variant)
    assert.deepEqual(body.input, [body.input[0], ...before.input.slice(1), ...variant === 'exact' ? output : [], trigger], variant)
    if (variant === 'exact') {
      assert.equal(summary[0].codexWs.requestPath, 'ws-restored')
      assert.equal(body.prompt_cache_key, before.prompt_cache_key)
      assert.equal(state.response.codexWsBinding.length, 64)
    }
    assert.deepEqual(summary[0].codexWs.output, [...before.input.slice(1), checkpoint])
    assert.doesNotMatch(JSON.stringify(body), /codexWsBinding|test-only|new-key/)
  }
  assert.equal(sent.length, 11, 'no warmup or extra generation on restart')
})

test('manual V2 falls back to just the selected range on any stale tail, branch or configuration', async () => {
  const config = { ...settings, transport: 'websocket' }
  const projection = { profile: { compat: { supportsMaxOutputTokens: true, supportsTemperature: true } } }
  for (const changed of ['text', 'extra', 'id', 'endpoint', 'prefix', 'limit', 'temperature', 'missing', 'reload']) {
    const chat = { ...options, sessionId: changed, maxTokens: 128000, temperature: 0.2 }
    install(deliver(snapshot('prior', 'answer')), deliver(compacted))
    const chunks = await Array.fromAsync(interceptedStream(chat, async () => ({ settings: config, transport: 'websocket' }), projection))
    const replayState = chunks.at(-1).replayState
    if (changed === 'id') replayState.response.responseId = 'other'
    if (changed === 'endpoint') replayState.response.endpoint = 'other'
    if (changed === 'reload') { delete replayState.response.codexWsBinding; closeIdleSockets() }
    const answer = { role: 'assistant', source: { kind: 'model', provider: chat.provider, model: chat.model, replayState },
      content: [{ type: 'text', text: changed === 'text' ? 'edited' : 'answer' }] }
    if (changed === 'extra') {
      answer.content.push({ type: 'text', text: 'extra' })
      replayState.blocks.push({ type: 'text' })
    }
    const selected = { ...chat, purpose: 'compaction' }
    if (changed === 'prefix') selected.messages = [{ role: 'user', content: [{ type: 'text', text: 'different' }] }]
    if (changed === 'limit') selected.maxTokens = 8192
    if (changed === 'temperature') selected.temperature = 0.5
    await remoteSummary(config, selected, projection, changed === 'missing' ? undefined : answer)
    const body = sent.at(-1).body
    assert.equal(body.previous_response_id, undefined, changed)
    assert.deepEqual(body.input, [...buildCreateBody(config, selected, { ...projection, transport: 'websocket' }).body.input,
      { type: 'compaction_trigger' }], changed)
  }
})

test('native compaction, other providers and opt-out sessions do not share the V2 lease', async () => {
  const config = { ...settings, transport: 'websocket' }
  const compact = { ...options, purpose: 'compaction' }
  const native = buildCreateBody(config, compact, { transport: 'websocket' })
  install(deliver(snapshot('native', 'text')), deliver(compacted), deliver(compacted), deliver(compacted), deliver(compacted))
  await run({ ...native, sessionId: options.sessionId, provider: options.provider, purpose: compact.purpose })
  await remoteSummary(config, compact, {})
  await remoteSummary(config, { ...compact, provider: 'b' }, {})
  await remoteSummary(config, { ...compact, sessionId: 'another' }, {})
  await remoteSummary(config, compact, { profile: { cacheRetention: 'none' } })
  assert.equal(connections.length, 5)
  assert.equal(sent[0].body.prompt_cache_key, promptCacheKey(options.sessionId, 'compaction', options.provider))
  assert.notEqual(sent[0].body.prompt_cache_key, sent[1].body.prompt_cache_key)
  assert.equal(sent[1].socket.headers['session-id'], thread)
  assert.equal(sent[1].socket.headers['thread-id'], thread)
  assert.notEqual(sent[2].body.prompt_cache_key, thread, 'another provider must not collide at the gateway')
  assert.equal(sent[3].body.prompt_cache_key, promptCacheKey('another', undefined, options.provider))
  assert.equal(sent[4].body.prompt_cache_key, undefined)
  assert.equal(sent[4].socket.headers['session-id'], thread)
  assert.equal(sent[4].socket.headers['thread-id'], thread)
})

test('remote V2 uses a fresh connection with the same identity while chat is busy', async () => {
  let busy
  install(socket => { busy = socket }, deliver(compacted), deliver(snapshot('continued', 'ok')))
  const chat = buildCreateBody(settings, options, { transport: 'websocket' })
  const first = run({ ...req, ...chat })
  await new Promise(setImmediate)
  await remoteSummary(settings, { ...options, purpose: 'compaction' }, {})
  assert.notEqual(sent[1].socket, busy)
  assert.equal(sent[1].socket.headers['session-id'], busy.headers['session-id'])
  busy.message(snapshot('original', 'answer'))
  await first
  const input = [...chat.body.input, ...snapshot('original', 'answer').response.output, ...chat.body.input]
  await run({ ...req, body: { ...chat.body, input } })
  assert.equal(sent[2].socket, busy)
  assert.equal(sent[2].body.previous_response_id, 'original')
})

test('a shorter pressure prefix prefers its exact warm branch without replaying the retained tail', async () => {
  const config = { ...settings, transport: 'websocket' }
  const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
  const messages = [...options.messages, user('retained tail')]
  const other = [user('different branch'), user('other tail')]
  const make = messages => ({ ...req, ...buildCreateBody(config, { ...options, messages }, { transport: 'websocket' }) })
  let pending
  install(socket => { pending = socket }, deliver(snapshot('target', 'ok')), deliver(compacted), deliver(snapshot('end', 'done')))
  const concurrent = run(make(other))
  await new Promise(setImmediate)
  await run(make(messages))
  pending.message(snapshot('other', 'answer'))
  await concurrent
  const { summary } = await remoteSummary(config, { ...options, purpose: 'compaction' }, {})
  assert.equal(sent[2].socket, sent[1].socket)
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(sent[2].body.input, [sent[1].body.input[0], { type: 'compaction_trigger' }])
  assert.equal(summary[0].codexWs.requestPath, 'ws-reused')
  await run(make([...other, { role: 'assistant', content: user('answer').content }, user('next')]))
  assert.equal(sent[3].socket, pending)
  assert.equal(sent[3].body.previous_response_id, 'other')
})

test('consecutive done-only relay events can seed V2, incomplete streams cannot', async () => {
  const config = { ...settings, transport: 'websocket' }
  const done = { type: 'response.output_item.done', output_index: 0, item: { ...snapshot('x', 'ok').response.output[0], id: 'm' } }
  const thin = { type: 'response.completed', response: { id: 'warm', output: [] } }
  const anonymous = { ...done, item: snapshot('x', 'ok').response.output[0] }
  const added = { ...done, type: 'response.output_item.added' }
  for (const [events, expected] of [[[done], 'warm'], [[anonymous], 'warm'], [[added, anonymous], 'warm'],
    [[added, { ...done, item: { ...done.item, id: 'unexpected' } }], undefined],
    [[{ ...done, output_index: 1 }], undefined], [[done, done], undefined],
    [[done, { ...done, output_index: 1, item: { ...done.item, type: 'reasoning' } }], undefined]]) {
    install(deliver(...events, thin), deliver(compacted))
    await run({ ...req, ...buildCreateBody(config, options, { transport: 'websocket' }) })
    const messages = [...options.messages, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]
    await remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {})
    assert.equal(sent.at(-1).body.previous_response_id, expected)
  }
})

test('expiry uses the WS retry budget, never a stale ID on reconnect', async () => {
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
  assert.equal((await run()).length, 2)
  assert.equal(sent.at(-1).body.previous_response_id, undefined)
  assert.equal(sent.length, 6)
})

test('WS forwards lifecycle events before output, ignores malformed JSON and always requests streaming', async () => {
  const created = { type: 'response.created', response: { id: 'r2' } }
  const progress = { type: 'response.in_progress', response: { id: 'r2' } }
  const ok = snapshot('r2', 'ok')
  install(deliver('{', created))
  const events = runTransport({ ...settings, streamMaxRetries: 0 }, 'websocket', req)
  assert.deepEqual((await events.next()).value, created)
  assert.equal(sent[0].body.stream, true)
  connections[0].message(progress)
  assert.deepEqual((await events.next()).value, progress)
  connections[0].message(ok)
  assert.deepEqual(await Array.fromAsync(events), [ok])
  assert.equal(sent.length, 1)
  assert.equal(connections[0].readyState, 1)
})

test('binary frames and mismatched ids retire the socket even with a queued completion', async () => {
  const ok = snapshot('r2', 'ok')
  install(socket => {
    const data = new TextEncoder().encode(JSON.stringify(ok)).buffer
    socket.dispatchEvent(new MessageEvent('message', { data }))
    socket.message(ok)
  }, deliver({ type: 'response.created', response: { id: 'r1' } }, ok),
    deliver({ ...ok, stream_id: 'unexpected' }))
  const send = () => Array.fromAsync(runTransport({ ...settings, streamMaxRetries: 0 }, 'websocket', req))
  for (const error of [/binary/, /id changed/, /stream id/]) await assert.rejects(send(), error)
  assert.equal(connections.length, 3)
  assert.ok(connections.every(socket => socket.readyState === 3))
})

test('fixed WS reconnects after idle and close, replays a delta in full and never switches to HTTP', async () => {
  const config = { ...settings, streamIdleTimeoutMs: 12, streamMaxRetries: 1 }
  const send = request => Array.fromAsync(runTransport(config, 'websocket', request))
  const next = extend('r1', 'first')
  install(deliver(snapshot('r1', 'first')), () => {}, deliver(snapshot('r2', 'second')), s => s.close(), s => s.close())
  await send(req)
  assert.deepEqual(await send(next), [snapshot('r2', 'second')])
  assert.equal(sent[1].body.previous_response_id, 'r1')
  assert.notEqual(sent[1].socket, sent[2].socket)
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(sent[2].body.input, next.body.input)
  const runtime = async () => ({ settings: config, transport: 'websocket' })
  const chunks = await Array.fromAsync(interceptedStream(options, runtime, {}))
  assert.equal(chunks.at(-1).reason.failure.code, 'CODEX_RETRY_EXHAUSTED')
  assert.equal(sent.length, 5)
  assert.deepEqual([1, 3, 4].map(i => sent[i].socket.readyState), [3, 3, 3])
  assert.equal(sent[2].socket.readyState, 1, 'a separate healthy lease stays reusable')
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

test('a header-only proxy prelude streams immediately and still permits an exact stale-ID replay', async () => {
  const previous = { type: 'error', status: 400, error: { type: 'invalid_request_error',
    code: 'previous_response_not_found', message: 'Previous response was not found. Retrying the full request.' } }
  for (const type of ['codex.response.metadata', 'response.metadata']) {
    const meta = { type, headers: { 'x-models-etag': 'offline' } }
    install(deliver(snapshot('r1', 'first')), deliver(meta, previous), deliver(snapshot('ok', 'next')))
    await run()
    const next = extend('r1', 'first')
    assert.deepEqual(await run(next), [meta, snapshot('ok', 'next')])
    assert.equal(sent.at(-2).body.previous_response_id, 'r1')
    assert.equal(sent.at(-1).body.previous_response_id, undefined)
    assert.deepEqual(sent.at(-1).body.input, next.body.input)
    closeIdleSockets()
  }
})

test('old-ID and expiry recovery require refusal before any output or metered work', async () => {
  const usage = { input_tokens: 70000, output_tokens: 1 }
  const failed = { type: 'error', status: 400, error: { code: 'previous_response_not_found' } }
  for (const events of [
    [{ ...failed, usage }],
    [{ ...failed, response: { usage } }],
    [{ ...failed, error: { ...failed.error, usage } }],
    [{ ...failed, status: 503 }],
    [{ ...failed, output: [checkpoint] }],
    [{ type: 'response.in_progress', response: { usage } }, failed],
    [{ type: 'codex.rate_limits', usage }, failed],
    [{ type: 'response.metadata', headers: {}, delta: 'already started' }, failed],
    [{ type: 'response.created', response: { output: [checkpoint] } }, failed],
    [{ ...failed, error: { code: 'websocket_connection_limit_reached' }, usage }],
  ]) {
    const before = sent.length
    install(deliver(snapshot('r1', 'first')), deliver(...events))
    await run()
    assert.deepEqual(await run(extend('r1', 'first')), events)
    assert.equal(sent.length, before + 2)
  }
})

test('charged V2 rejection or partial events never cause a second compact request on WS, SSE or HTTP', async () => {
  const error = { code: 'invalid_request_error', message: 'unsupported compaction_trigger' }
  const failed = { type: 'error', status: 400, error }
  const usage = { input_tokens: 70000, output_tokens: 1 }
  const summary = transport => remoteSummary({ ...settings, transport }, { ...options, purpose: 'compaction' }, {})
  install(deliver({ ...failed, usage }))
  let requests = 0
  globalThis.fetch = async () => { requests++; return Response.json({ error }) }
  await assert.rejects(summary('websocket'), /unsupported compaction_trigger/)
  assert.equal(requests, 0)
  for (const frames of [
    [{ ...failed, response: { usage } }], [{ ...failed, output: [checkpoint] }],
    [{ type: 'response.created', usage }, failed], [{ type: 'response.reasoning_summary_part.done' }, failed],
    [{ type: 'response.content_part.added' }, failed], [{ type: 'response.function_call_arguments.done' }, failed],
    [{ type: 'response.compaction.in_progress' }, failed],
  ]) {
    requests = 0
    globalThis.fetch = async () => {
      requests++
      return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''))
    }
    await assert.rejects(summary('sse'), /unsupported compaction_trigger/)
    assert.equal(requests, 1)
  }
  for (const envelope of [{ error, usage }, { error, output: [checkpoint] }, { error: { ...error, usage } }]) {
    requests = 0
    globalThis.fetch = async () => { requests++; return Response.json(envelope, { status: 400 }) }
    await assert.rejects(summary('sse'), /unsupported compaction_trigger/)
    assert.equal(requests, 1)
  }
})

test('a metered or partially generated failure is outside DSH default automatic retry codes', async () => {
  const usage = { input_tokens: 70000, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1 }
  const failure = { type: 'error', status: 503, headers: { 'retry-after': '0' }, error: { code: 'server_error', message: 'unavailable' } }
  const generate = transport => Array.fromAsync(interceptedStream(options, async () => ({ settings, transport }), {}))
  install(deliver(failure), deliver(snapshot('recovered', 'ok')), deliver({ ...failure, usage }),
    deliver({ type: 'response.output_text.delta', delta: 'some' }, failure),
    deliver({ type: 'response.completed', response: { output: [], usage } }))
  const recovered = await generate('websocket')
  assert.equal(recovered.at(-1).reason.kind, 'stop')
  assert.deepEqual(recovered.filter(c => c.type === 'block-end').map(c => c.block.text), ['ok'])
  assert.equal(sent.length, 2)
  const metered = await generate('websocket')
  assert.equal(metered.at(-2).usage.cacheReadTokens, 0)
  assert.equal(metered.at(-1).reason.failure.code, 'CODEX_REPLAY_BLOCKED')
  assert.equal(metered.at(-1).reason.failure.status, 503)
  assert.equal((await generate('websocket')).at(-1).reason.failure.code, 'CODEX_REPLAY_BLOCKED')
  const empty = await generate('websocket')
  assert.deepEqual(empty.map(c => c.type), ['usage', 'finish'])
  assert.equal(empty.at(-1).reason.kind, 'stop')
  assert.equal(empty[0].usage.inputTokens, 70000)
  assert.equal(sent.length, 5)
  globalThis.fetch = async () => Response.json({ error: failure.error, usage }, { status: 503 })
  const http = await generate('sse')
  assert.equal(http.at(-1).reason.failure.code, 'CODEX_REPLAY_BLOCKED')
  assert.equal(http.at(-2).usage.inputTokens, 70000)
})

test('partial terminal usage keeps previously reported output and timing without double billing', async () => {
  const early = { type: 'response.in_progress', response: { usage: { output_tokens: 23 } } }
  install(deliver(early, { ...snapshot('partial', 'ok'), usage: { input_tokens: 41 } }))
  const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'websocket' }), {}))
  assert.deepEqual(chunks.filter(c => c.type === 'usage').map(c => c.usage), [{ inputTokens: 41, outputTokens: 23, totalTokens: 64 }])
  assert.equal(chunks.at(-1).replayState.response.codexWsTiming.outputTokens, 23)
})

test('early usage is recovered once, terminal cumulative totals win, and regular misses are not retried', async () => {
  const early = { type: 'response.in_progress', response: { usage: { input_tokens: 4096, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1 } } }
  const finalUsage = { input_tokens: 4096, input_tokens_details: { cached_tokens: 3072 }, output_tokens: 15 }
  const generate = () => Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'websocket' }), {}))
  install(deliver(early, snapshot('charged', 'ok')), deliver(early, { ...snapshot('other', 'ok'), usage: finalUsage }),
    deliver(early, { type: 'error', status: 503, error: { code: 'server_error' } }),
    deliver(early, compacted), deliver(early, { ...compacted, usage: finalUsage }))
  for (const [read, out, kind] of [[0, 1, 'stop'], [3072, 15, 'stop'], [0, 1, 'error']]) {
    const events = await generate()
    assert.equal(events.filter(e => e.type === 'usage').length, 1)
    assert.equal(events.at(-2).usage.outputTokens, out)
    assert.equal(events.at(-2).usage.cacheReadTokens, read)
    assert.equal(events.at(-1).reason.kind, kind)
    if (kind === 'error') assert.equal(events.at(-1).reason.failure.code, 'CODEX_REPLAY_BLOCKED')
  }
  for (const read of [0, 3072]) {
    const result = await remoteSummary({ ...settings, transport: 'websocket' }, { ...options, purpose: 'compaction' }, {})
    assert.equal(result.usage.cacheReadTokens, read)
  }
  assert.equal(sent.length, 5)
})

test('an exact gateway rejection without its code is recoverable, generic 400s and conflicting errors are not', async () => {
  const message = 'Previous response was not found. Retrying the full request.'
  const rejected = { type: 'error', status: 400, error: { type: 'invalid_request_error', message } }
  install(deliver(snapshot('r1', 'first')), deliver(rejected), deliver(snapshot('r2', 'next')))
  await run()
  assert.deepEqual(await run(extend('r1', 'first')), [snapshot('r2', 'next')])
  assert.equal(sent.length, 3)
  for (const error of [{ message: 'Previous response was not found.' }, { message, code: 'rate_limit_exceeded' }, { message, param: 'tools' }]) {
    install(deliver(snapshot('r1', 'first')), deliver({ ...rejected, error }))
    await run()
    assert.deepEqual(await run(extend('r1', 'first')), [{ ...rejected, error }])
  }
  assert.equal(sent.length, 9)
})

test('errors after provider output do not cause a second attempt', async () => {
  const delta = { type: 'response.output_text.delta', delta: 'partial' }
  const missing = { type: 'error', error: { code: 'previous_response_not_found' } }
  install(deliver(snapshot('r1', 'first')), deliver(delta, missing))
  await run()
  assert.deepEqual(await run(extend('r1', 'first')), [delta, missing])
  assert.equal(sent.length, 2)
})

test('WS and local HTTP release reasoning and text deltas before the next upstream frame', async t => {
  const reason = { type: 'response.reasoning_summary_text.delta', output_index: 0, summary_index: 0, delta: 'early' }
  const text = { type: 'response.output_text.delta', output_index: 1, content_index: 0, delta: 'visible' }
  const end = { type: 'response.completed', response: { id: 'done', output: [] } }
  let send, body
  const server = createServer(async (request, response) => {
    let json = ''
    for await (const chunk of request) json += chunk
    body = JSON.parse(json)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    send = event => {
      response.write('data: ' + JSON.stringify(event) + '\n\n')
      if (event === end) response.end()
    }
    send(reason)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const cfg = { ...resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: 'local-test' }),
    streamMaxRetries: 0, requestMaxRetries: 0, streamIdleTimeoutMs: 1000, unboundedConnectionRetries: false }
  for (const transport of ['sse', 'websocket']) {
    if (transport === 'websocket') install(socket => {
      body = sent[0].body
      send = event => socket.message(event)
      send(reason)
    })
    const stream = interceptedStream({ ...options, signal: AbortSignal.timeout(3000) }, async () => ({ settings: cfg, transport }), {})
    const next = async () => (await stream.next()).value
    assert.equal((await next()).blockType, 'reasoning')
    assert.equal(body.stream, true)
    assert.deepEqual(await next(), { type: 'reasoning-delta', index: 0, text: 'early' })
    send(text)
    assert.equal((await next()).blockType, 'text')
    assert.deepEqual(await next(), { type: 'text-delta', index: 1, text: 'visible' })
    send(end)
    const rest = await Array.fromAsync(stream)
    assert.deepEqual(rest.map(c => c.type), ['block-end', 'block-end', 'finish'])
    assert.equal(rest.at(-1).reason.kind, 'stop')
  }
})

test('SSE fallback handles split CRLF, UTF-8, multiple data lines and stops on the terminal frame', async () => {
  const terminal = snapshot('r', '中文')
  const lines = ': keep-alive\r\n\r\ndata: broken\r\n\r\ndata: {"type":"response.created",\r\ndata: "response":{"id":"r"}}\r\n\r\n' +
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

test('HTTP fallback retains error facts and rejects a stalled or nonterminal SSE stream', async t => {
  t.mock.method(performance, 'now', () => 0)
  const stream = () => Array.fromAsync(interceptedStream(options, async () => ({ settings: { ...settings, streamMaxRetries: 0 }, transport: 'sse' }), {}))
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'invalid key test-only' } }),
    { status: 401, headers: { 'x-request-id': 'a', 'retry-after': '12' } })
  assert.deepEqual((await stream())[0].reason.failure, {
    code: 'AUTH', status: 401, message: 'invalid key [redacted]', requestId: 'a', providerRetryAfterMs: 12000,
  })
  globalThis.fetch = async () => new Response('data: [DONE]\n\n')
  assert.equal((await stream())[0].reason.failure.code, 'CODEX_RETRY_EXHAUSTED')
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

test('a refused ID followed by handshake failure can recover with the entire input over HTTP', async () => {
  install(deliver(snapshot('r1', 'first')), deliver({ type: 'error', error: { code: 'previous_response_not_found' } }))
  await run()
  globalThis.WebSocket = class { constructor() { throw Error('reconnect failed') } }
  let http = 0
  const next = extend('r1', 'first')
  globalThis.fetch = async (_, init) => {
    http++
    const body = JSON.parse(init.body)
    assert.deepEqual(body.input, next.body.input)
    assert.equal(body.previous_response_id, undefined)
    return new Response('data: ' + JSON.stringify(snapshot('http', 'ok')) + '\n\n')
  }
  assert.deepEqual(await run(next), [snapshot('http', 'ok')])
  assert.equal(http, 1)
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

const startupOnly = { ...req, body: { model: 'test', prompt_cache_key: thread, input: [{ role: 'developer', content: 'rules' }] } }
const ready = { ...req, body: { ...startupOnly.body, input: [...startupOnly.body.input, ...req.body.input] } }
const warmDone = { type: 'response.completed', response: { id: 'warmed', output: [] } }

test('ready input wins an opening startup handshake and does not wait for a speculative frame', async () => {
  install(deliver(snapshot('r1', 'ok')))
  const starting = prewarmSession(settings, startupOnly)
  await Promise.all([starting, run(ready)])
  assert.equal(connections.length, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.generate, undefined)
  assert.deepEqual(sent[0].body.input, ready.body.input)
  await prewarmSession(settings, startupOnly)
  assert.equal(connections.length, 1)
})

test('once prewarm has committed, the consumer waits for the same socket and never warms a reconnect', async () => {
  const sentWarm = Promise.withResolvers()
  install(s => sentWarm.resolve(s), deliver(snapshot('r1', 'ok')), deliver(snapshot('r2', 'again')))
  const starting = prewarmSession(settings, startupOnly)
  const socket = await sentWarm.promise
  const pending = run(ready)
  await new Promise(setImmediate)
  assert.equal(sent.length, 1)
  assert.equal(connections.length, 1)
  socket.message(warmDone)
  await Promise.all([starting, pending])
  assert.equal(sent[1].body.previous_response_id, 'warmed')
  assert.deepEqual(sent[1].body.input, req.body.input)
  socket.close()
  await prewarmSession(settings, startupOnly)
  await run(ready)
  assert.equal(sent.length, 3)
  assert.equal(sent[2].body.generate, undefined)
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(sent[2].body.input, ready.body.input)
})

test('an edited developer prefix cannot reuse the prewarm ID or turn state', async () => {
  install(deliver({ type: 'response.metadata', headers: { 'x-codex-turn-state': 'warm-only' } }, warmDone),
    deliver(snapshot('r1', 'ok')))
  await prewarmSession(settings, startupOnly)
  const input = [{ role: 'developer', content: 'changed' }, ...req.body.input]
  await run({ ...ready, body: { ...ready.body, input } })
  assert.equal(sent[1].body.previous_response_id, undefined)
  assert.equal(sent[1].body.client_metadata['x-codex-turn-state'], undefined)
  assert.deepEqual(sent[1].body.input, input)
})

test('speculation is limited to idle, cache-enabled, WS-first startup prefixes', async () => {
  install()
  for (const extra of [{ prewarm: false }, { transport: 'sse' }, { transport: 'websocket' }, { persistent: true }]) {
    await prewarmSession({ ...settings, ...extra }, startupOnly)
  }
  for (const item of [ready, { ...startupOnly, window: 1 }, { ...startupOnly, purpose: 'title' },
    { ...startupOnly, body: { input: startupOnly.body.input } }]) await prewarmSession(settings, item)
  await prewarmSession(settings, startupOnly, () => false)
  assert.equal(connections.length, 0)
})

test('disposal aborts a pending prewarm and cannot seed a reopened session', async () => {
  const sentWarm = Promise.withResolvers()
  install(s => sentWarm.resolve(s), deliver(snapshot('r1', 'ok')))
  const { pool, dispose } = mountSocketPool()
  const cfg = { ...settings, socketPool: pool }
  const starting = prewarmSession(cfg, startupOnly)
  const socket = await sentWarm.promise
  closeSession(pool, req.sessionId)
  await starting
  assert.equal(socket.readyState, 3)
  assert.equal(pool.idle.size, 0)
  await Array.fromAsync(runTransport(cfg, 'auto', ready))
  assert.equal(sent[1].body.previous_response_id, undefined)
  dispose()
})

test('the host warms scoped system instructions only, reuses the matching ID and preserves TTL options', async () => {
  const selection = { provider: 'a', model: 'custom', reasoningEffort: 'max' }
  const agent = { model: { current: () => selection }, session: { id: 'same' }, status: 'idle',
    inbox: { nextTurn: [], nextStep: [] } }
  const prefs = { enabled: true, transport: 'auto', cacheTtl: '30m' }
  const route = { provider: 'a', profile: {} }
  const state = { preferences: () => prefs, routes: () => [route], persistent: () => false }
  const tools = [{ name: 'tool', parameters: { type: 'object' } }, { name: 'deferred', parameters: { type: 'object' }, deferLoading: true }]
  const cfg = { ...settings, responsesLite: true, cacheTtl: prefs.cacheTtl }
  const config = { ...selection, maxTokens: 512 }
  const services = { systemPrompt: { assemble: async ({ scope, toolSet }) => {
    assert.equal(scope, agent)
    assert.ok(toolSet)
    return { tools, contexts: [{ text: 'not-for-prewarm' }], systemUpdates: () => [
      { message: { role: 'system', content: [{ type: 'text', text: 'rules' }] } },
    ] }
  } }, tools: { resolve: async () => ({ dispose() { released++ } }) } }
  let released = 0
  const host = { get: key => services[key], llm: { prepareCall: async () => ({ config }) } }
  const start = (raw = {}) => prepareStartup(host, raw, state, async () => ({ settings: cfg, transport: 'auto' }),
    agent, new AbortController().signal)
  install(deliver(warmDone), deliver(snapshot('done', 'ok')))
  await start({ prewarm: false })
  agent.inbox.nextTurn.push('queued')
  await start()
  agent.inbox.nextTurn.pop()
  assert.equal(connections.length, 0)
  await start()
  assert.equal(released, 1)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body.generate, false)
  assert.equal(sent[0].body.tools, undefined)
  assert.deepEqual(sent[0].body.input[0].tools[0].tools.map(t => t.name), ['tool', 'deferred'], 'deferred tools must match projectOptions turn 1')
  assert.equal(sent[0].body.input[1].role, 'developer')
  assert.deepEqual(sent[0].body.input[1].content, [{ type: 'input_text', text: 'rules' }])
  const projected = await projectOptions({ ...options, ...config, tools, system: 'rules' }, {
    resolvePath: () => undefined, modelInfo: async () => ({}), readImage: async () => { throw Error('unused') }, imageLimits: () => ({}),
  })
  const built = buildCreateBody(cfg, projected, { transport: 'auto' })
  await Array.fromAsync(runTransport(cfg, 'auto', { ...req, ...built }))
  assert.equal(sent[1].body.previous_response_id, 'warmed')
  // A fresh idle session can re-prewarm on model switch before Turn 1, closing the stale prewarm socket.
  const autoCfg = { ...cfg, transport: 'auto' }
  const switched = { ...selection, model: 'custom-v2', maxTokens: 512 }
  const firstBuilt = buildCreateBody(autoCfg, { ...options, sessionId: 'switch-before-turn1', ...config, messages: [], tools: [], system: 'rules' }, { transport: 'auto' })
  const secondBuilt = buildCreateBody(autoCfg, { ...options, sessionId: 'switch-before-turn1', ...switched, messages: [], tools: [], system: 'rules' }, { transport: 'auto' })
  const beforeSwitch = sent.length
  install(deliver(warmDone), deliver({ type: 'response.completed', response: { id: 'warmed-v2', output: [] } }), deliver(snapshot('done-v2', 'ok')))
  await prewarmSession(autoCfg, { ...req, sessionId: 'switch-before-turn1', ...firstBuilt })
  await prewarmSession(autoCfg, { ...req, sessionId: 'switch-before-turn1', ...secondBuilt })
  assert.equal(sent.length, beforeSwitch + 2, 'switching model before Turn 1 triggers a fresh prewarm')
  assert.equal(sent.at(-1).body.model, 'custom-v2')
  const turnOnV2 = buildCreateBody(autoCfg, { ...options, sessionId: 'switch-before-turn1', ...switched, tools: [], system: 'rules',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }] }, { transport: 'auto' })
  await Array.fromAsync(runTransport(autoCfg, 'auto', { ...req, sessionId: 'switch-before-turn1', ...turnOnV2 }))
  assert.equal(sent.at(-1).body.previous_response_id, 'warmed-v2')
})

test('WS first: prewarm contains only the prefix; routing is scoped to the tool round, never the next user', async () => {
  const developer = { role: 'developer', content: 'stable' }
  const first = { ...req, body: { prompt_cache_key: 'same', input: [developer, ...req.body.input] } }
  const meta = value => ({ type: 'response.metadata', headers: { 'X-Codex-Turn-State': value } })
  const done = (id, output) => ({ type: 'response.completed', response: { id, output } })
  const call = { type: 'function_call', call_id: 'call', name: 'sum', arguments: '{}' }
  const result = { type: 'function_call_output', call_id: 'call', output: '42' }
  const answer = snapshot('answer', 'ok')
  const confirmed = { type: 'response.output_item.done', item: call }
  install(deliver(meta('route-A'), done('warm', [])), deliver(meta('ignored'), confirmed, done('r1', [call])),
    deliver(answer), deliver(snapshot('next', 'fine')))
  await prewarmSession(settings, { ...first, body: { ...first.body, input: [developer] } })
  assert.deepEqual(await run(first), [meta('ignored'), confirmed, done('r1', [call])])
  const follow = { ...first.body, input: [...first.body.input, call, result] }
  await run({ ...first, body: follow })
  await run({ ...first, body: { ...follow, input: [...follow.input, ...answer.response.output, ...req.body.input] } })
  assert.equal(connections.length, 1)
  const frames = sent.map(entry => entry.body)
  assert.deepEqual(frames.map(b => b.previous_response_id), [undefined, 'warm', 'r1', 'answer'])
  assert.deepEqual(frames.map(b => b.generate), [false, undefined, undefined, undefined])
  assert.deepEqual(frames.map(b => b.input), [[developer], req.body.input, [result], req.body.input])
  assert.deepEqual(frames.map(b => b.client_metadata['x-codex-turn-state']), [undefined, 'route-A', 'route-A', undefined])
})

test('a refused warmup is discarded; a new socket receives the whole logical input exactly once', async () => {
  const body = { prompt_cache_key: 'same', input: [{ role: 'developer', content: 'rules' }, ...req.body.input] }
  install(deliver({ type: 'error', status: 400, error: { message: 'unsupported generate' } }), deliver(snapshot('ok', 'done')))
  await prewarmSession(settings, { ...req, body: { ...body, input: body.input.slice(0, 1) } })
  assert.deepEqual(await run({ ...req, body }), [snapshot('ok', 'done')])
  assert.equal(connections.length, 2)
  assert.equal(sent[0].body.generate, false)
  assert.equal(sent[1].body.previous_response_id, undefined)
  assert.deepEqual(sent[1].body.input, body.input)
  assert.equal(sent[1].body.generate, undefined)
})

test('a recoverable stale socket reconnects with full input; the next turn continues from the new baseline', async () => {
  const seen = []
  const first = snapshot('old', 'first')
  const second = snapshot('fresh', 'second')
  const created = { type: 'response.created', response: { id: 'lost' } }
  install(deliver(first), s => { s.message(created); s.close() },
    deliver(second), deliver(snapshot('third', 'ok')))
  await run()
  const next = extend('old', 'first')
  assert.deepEqual(await run({ ...next, onTransport: (_, path) => seen.push(path) }), [created, second])
  assert.deepEqual(seen, ['ws-delta', 'ws-retry'])
  assert.equal(connections[0].readyState, 3)
  assert.deepEqual(sent[2].body.input, next.body.input)
  assert.equal(sent[2].body.previous_response_id, undefined)
  await run({ ...req, body: { input: [...next.body.input, ...second.response.output, ...req.body.input] } })
  assert.equal(sent[3].body.previous_response_id, 'fresh')
  assert.deepEqual(sent[3].body.input, req.body.input)
})

test('fallback is sticky per session and route, carries turn state once and clears on route reset', async () => {
  const root = {}
  let mount = mountSocketPool(root)
  const http = []
  const call = (request = req, extra = {}) => Array.fromAsync(runTransport(
    { ...settings, streamMaxRetries: 0, socketPool: mount.pool, ...extra }, 'auto', request))
  install(s => { s.message({ type: 'response.metadata', headers: { 'X-CODEX-TURN-STATE': 'a' } }); s.close() },
    ...['other session', 'title', 'rotated', 'reset'].map(label => deliver(snapshot(label, 'ok'))))
  globalThis.fetch = async (_, init) => {
    http.push(init)
    return new Response('data: ' + JSON.stringify(snapshot('http', 'ok')) + '\n\n')
  }
  await call()
  mount.dispose()
  mount = mountSocketPool(root)
  await call()
  await call({ ...req, sessionId: 'another' })
  await call({ ...req, purpose: 'session-title' })
  await call(req, { apiKey: 'rotated' })
  await call()
  assert.equal(http.length, 3)
  assert.deepEqual(http.map(r => r.headers['x-codex-turn-state']), ['a', undefined, undefined])
  assert.equal(connections.length, 4)
  closeIdleSockets('a', mount.pool)
  await call()
  assert.equal(connections.length, 5)
  closeIdleSockets(undefined, mount.pool)
  mount.dispose()
})

test('a stream idle timeout can reconnect, but an abort during retry-after never opens another socket', async () => {
  const control = new AbortController()
  const limited = { type: 'error', status: 429, headers: { 'retry-after': '60' }, error: { code: 'rate_limit_exceeded' } }
  install(() => {}, deliver(snapshot('fresh', 'ok')), s => { s.message(limited); setImmediate(() => control.abort()) })
  assert.deepEqual(await Array.fromAsync(runTransport({ ...settings, streamIdleTimeoutMs: 8 }, 'auto', req)), [snapshot('fresh', 'ok')])
  await assert.rejects(run({ ...req, signal: control.signal }), /aborted/)
  assert.equal(connections.length, 2)
  assert.equal(connections[1].readyState, 3)
})

test('auto owns the complete retry budget; a terminal failure cannot start the DSH normal loop again', async () => {
  const error = { type: 'error', status: 503, error: { code: 'server_error', message: 'offline' }, headers: { 'retry-after': '0' } }
  install(...Array.from({ length: 6 }, () => deliver(error)))
  let posts = 0
  globalThis.fetch = async () => {
    posts++
    return Response.json({ error: error.error }, { status: 503, headers: { 'retry-after': '0', 'x-request-id': 'final' } })
  }
  const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'auto' }), {}))
  const failure = chunks.at(-1).reason.failure
  assert.equal(failure.code, 'CODEX_RETRY_EXHAUSTED')
  assert.equal(failure.status, 503)
  assert.equal(failure.requestId, 'final')
  assert.equal(connections.length, 6)
  assert.equal(posts, 6 * 5, 'initial + 5 streams, each initial + 4 HTTP attempts')
})

test('WS disconnect discards provisional usage and item identities before restarting a fresh attempt', async () => {
  for (const transport of ['websocket', 'auto']) {
    const before = sent.length
    const usage = { input_tokens: 300, output_tokens: 2 }
    install(s => {
      s.message({ type: 'response.created', response: { id: 'lost', usage } })
      s.message({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'stale' } })
      s.dispatchEvent(new Event('error'))
    }, deliver(snapshot('new', 'ok')))
    const result = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport }), {}))
    assert.equal(result.at(-1).reason.kind, 'stop')
    assert.equal(result.at(-1).replayState.response.codexWsPath, 'ws-retry')
    assert.deepEqual(result.filter(c => c.type === 'block-end').map(c => c.block.text), ['ok'])
    assert.ok(!result.some(c => c.type === 'usage'))
    assert.equal(sent.length, before + 2)
    assert.notEqual(sent.at(-1).socket, sent.at(-2).socket)
    closeIdleSockets()
  }
})

test('published text and tool blocks hand a disconnect to a new DSH attempt, not the same assembler', async () => {
  for (const transport of ['auto', 'websocket']) for (const event of [
    { type: 'response.output_text.delta', delta: 'partial' },
    { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'old', name: 'sum', arguments: '{' } },
  ]) {
    const before = connections.length
    install(s => { s.message(event); s.close() })
    const result = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport }), {}))
    assert.equal(result.at(-1).reason.failure.code, 'TRANSPORT')
    assert.equal(result.filter(c => c.type === 'finish').length, 1)
    assert.ok(!result.some(c => c.type === 'block-end' && c.block.type === 'tool-call'))
    assert.equal(connections.length, before + 1)
  }
})

test('a WS disconnect drops staged V2 items and usage before retrying the same trigger', async () => {
  install(s => {
    s.message({ type: 'response.output_item.done', item: { ...checkpoint, encrypted_content: 'lost' }, usage: { input_tokens: 99 } })
    s.close()
  }, deliver(compacted))
  const result = await remoteSummary({ ...settings, transport: 'websocket' }, { ...options, purpose: 'compaction' }, {})
  assert.equal(result.summary[0].codexWs.requestPath, 'ws-retry')
  assert.equal(result.usage, undefined)
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1].body.input, sent[0].body.input)
})

test('only a 1009 before the first WS frame switches auto directly to SSE', async () => {
  const tooLarge = s => s.dispatchEvent(Object.assign(new Event('close'), { code: 1009 }))
  const created = { type: 'response.created', response: { id: 'gone' } }
  install(s => { s.message(created); tooLarge(s) },
    deliver(snapshot('reconnected', 'ok')), tooLarge)
  let posts = 0
  globalThis.fetch = async () => { posts++; return new Response('data: ' + JSON.stringify(snapshot('sse', 'ok')) + '\n\n') }
  assert.deepEqual(await run(), [created, snapshot('reconnected', 'ok')])
  assert.equal(posts, 0)
  assert.deepEqual(await run(), [snapshot('sse', 'ok')])
  assert.equal(posts, 1)
  assert.equal(sent.length, 3)
})

test('an uncommitted steer is offered again after a WS drop and commits once on the successor', async () => {
  let commits = 0
  const notices = []
  const steering = {
    listen(offer) {
      if (!commits) offer({ id: 'msg', text: 'updated', commit() { commits++ } })
      return () => {}
    },
    contains: () => false,
    notice: state => notices.push(state),
  }
  const created = id => ({ type: 'response.created', response: { id } })
  const accepted = id => ({ type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: id } })
  install(deliver(created('lost')), s => queueMicrotask(() => { s.message(accepted('lost')); s.close() }),
    deliver(created('new')), s => queueMicrotask(() => {
      deliver(accepted('new'), { type: 'response.completed', response: { id: 'new', output: [] } },
        created('successor'), snapshot('successor', 'ok'))(s)
    }))
  const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'websocket' }), {},
    undefined, undefined, undefined, undefined, steering))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(commits, 1)
  assert.deepEqual(sent.map(s => s.body.type), ['response.create', 'response.steer', 'response.create', 'response.steer'])
  assert.notEqual(sent[0].socket, sent[2].socket)
  assert.equal(sent[3].body.previous_response_id, 'new')
  assert.deepEqual(notices.map(n => n.kind), ['sent', 'fallback', 'sent', 'delivered'])
})

test('closing WS with 1000 before the steering successor hands the input to the native next step once', async () => {
  const created = { type: 'response.created', response: { id: 'origin' } }
  const accepted = { type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'origin' } }
  for (const [kind, terminal] of [['completed', snapshot('origin', 'predecessor')], ['steered', {
    ...snapshot('origin', 'predecessor'), type: 'response.incomplete',
  }]]) {
    Object.assign(terminal.response, { usage: { input_tokens: 13, output_tokens: 4, total_tokens: 17 },
      ...(kind === 'steered' ? { status: 'incomplete', incomplete_details: { reason: 'steered' } } : {}) })
    const notices = [], queue = [{ id: 'msg', text: 'updated', commit: () => assert.fail('committed before successor') }]
    const steering = { contains: () => false, listen(offer) { if (queue.length) offer(queue[0]); return () => {} },
      notice: state => notices.push(state) }
    const config = { ...settings, streamMaxRetries: 0 }
    const generate = messages => Array.fromAsync(interceptedStream({ ...options, messages },
      async () => ({ settings: config, transport: 'auto' }), {}, undefined, undefined, undefined, undefined, steering))
    const count = sent.length
    install(deliver(created), s => queueMicrotask(() => { deliver(accepted, terminal)(s); s.close(1000) }),
      deliver(snapshot('next-step', 'answer to update')))
    const predecessor = await generate(options.messages)
    const finish = predecessor.at(-1)
    assert.equal(finish.reason.kind, 'stop')
    assert.equal(finish.replayState.response.codexWsSteerFallback, kind)
    assert.equal(finish.replayState.response.codexWsSteered, undefined)
    assert.equal(finish.replayState.response.codexWsBinding, undefined)
    assert.deepEqual(predecessor.filter(c => c.type === 'usage').map(c => c.usage.totalTokens), [17])
    assert.deepEqual(predecessor.filter(c => c.type === 'block-end').map(c => c.block.text), ['predecessor'])
    assert.deepEqual(notices, [{ kind: 'sent', messageId: 'msg' }, { kind: 'fallback', messageId: 'msg' }])
    assert.equal(sent.length, count + 2)
    assert.equal(queue.length, 1)
    const nativeInput = queue.shift()
    const next = await generate([...options.messages, { role: 'assistant', content: [{ type: 'text', text: 'predecessor' }],
      source: { provider: options.provider, model: options.model, replayState: finish.replayState } },
    { role: 'user', id: nativeInput.id, content: [{ type: 'text', text: nativeInput.text }] }])
    assert.equal(next.at(-1).reason.kind, 'stop')
    assert.equal(sent.length, count + 3)
    assert.notEqual(sent[count].socket, sent[count + 2].socket)
    assert.equal(sent[count + 2].body.previous_response_id, undefined)
    assert.equal(JSON.stringify(sent[count + 2].body.input).split('updated').length, 2)
    assert.equal(notices.length, 2)
  }
})

test('withdrawal and editing discard the stale successor and its already-buffered text and tool calls', async () => {
  const call = { type: 'function_call', id: 'stale-tool', call_id: 'stale-call', name: 'add', arguments: '{}' }
  for (const edit of [false, true]) {
    const original = { id: 'msg', text: 'old-request' }, revised = { ...original, text: 'edited-request' }
    const queue = [original], notices = []
    let commits = 0
    const steering = { contains: () => false, listen(offer) {
      const entry = queue[0]
      if (entry) offer({ ...entry, commit() {
        if (queue[0]?.text !== entry.text) return false
        commits++; queue.shift(); return true
      } })
      return () => {}
    }, notice: event => notices.push(event.kind) }
    const generate = messages => Array.fromAsync(interceptedStream({ ...options, messages },
      async () => ({ settings, transport: 'auto' }), {}, undefined, undefined, undefined, undefined, steering))
    const terminal = snapshot('origin', 'predecessor')
    Object.assign(terminal.response, { usage: { input_tokens: 13, output_tokens: 4, total_tokens: 17 } })
    if (edit) Object.assign(terminal, { type: 'response.incomplete', response: {
      ...terminal.response, status: 'incomplete', incomplete_details: { reason: 'steered' },
    } })
    const count = sent.length
    install(deliver({ type: 'response.created', response: { id: 'origin' } }), s => queueMicrotask(() => {
      deliver({ type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'origin' } }, terminal)(s)
      queue.splice(0, 1, ...(edit ? [revised] : []))
      // All stale frames arrive in the same batch, before the consumer drains the predecessor.
      deliver({ type: 'response.created', response: { id: 'stale', previous_response_id: 'origin' } },
        { type: 'response.output_text.delta', response_id: 'stale', output_index: 0, delta: 'stale text' },
        { type: 'response.output_item.done', response_id: 'stale', output_index: 1, item: call },
        { type: 'response.completed', response: { id: 'stale', output: [snapshot('stale', 'stale text').response.output[0], call],
          usage: { input_tokens: 100, output_tokens: 1, total_tokens: 101 } } })(s)
    }), deliver(snapshot('clean', 'fresh reply')))
    const chunks = await generate(options.messages)
    const finish = chunks.at(-1)
    assert.equal(finish.reason.kind, 'stop')
    assert.equal(finish.replayState.response.responseId, 'origin')
    assert.equal(finish.replayState.response.codexWsSteered, undefined)
    assert.equal(finish.replayState.response.codexWsSteerFallback, edit ? 'steered' : 'completed')
    assert.equal(finish.replayState.response.codexWsBinding, undefined)
    assert.deepEqual(chunks.filter(c => c.type === 'block-end').map(c => c.block.text), ['predecessor'])
    assert.ok(!chunks.some(c => c.type === 'tool-call-delta' || c.blockType === 'tool-call' || c.text === 'stale text'))
    assert.deepEqual(chunks.filter(c => c.type === 'usage').map(c => c.usage.totalTokens), [17])
    assert.equal(commits, 0)
    assert.deepEqual(queue, edit ? [revised] : [])
    assert.deepEqual(notices, ['sent', 'fallback'])
    assert.deepEqual(sent.slice(count).map(x => x.body.type), ['response.create', 'response.steer'])
    assert.equal(sent[count].socket.readyState, 3)
    const next = queue.shift() ?? { id: 'another', text: 'another-request' }
    const fresh = await generate([...options.messages, { role: 'assistant', content: [{ type: 'text', text: 'predecessor' }],
      source: { provider: options.provider, model: options.model, replayState: finish.replayState } },
    { role: 'user', id: next.id, content: [{ type: 'text', text: next.text }] }])
    assert.equal(fresh.at(-1).reason.kind, 'stop')
    assert.equal(sent.length, count + 3)
    assert.equal(sent[count + 2].body.previous_response_id, undefined)
    assert.notEqual(sent[count].socket, sent[count + 2].socket)
    assert.doesNotMatch(JSON.stringify(sent[count + 2].body.input), /old-request|stale text|stale-call/)
    assert.equal(JSON.stringify(sent[count + 2].body.input).split(next.text).length, 2)
  }
})

test('missing or unsafe predecessors and provider failures are not successful steering fallback', async () => {
  const created = { type: 'response.created', response: { id: 'origin' } }
  const accepted = { type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'origin' } }
  const terminal = snapshot('origin', 'not injected')
  const incompleteTool = { type: 'response.incomplete', response: { id: 'origin', incomplete_details: { reason: 'steered' }, output: [
    { type: 'function_call', name: 'tool', call_id: 'incomplete', arguments: '{}' },
  ] } }
  const notices = []
  let withdrawn = false
  const steering = { contains: () => false, listen(offer) {
    offer({ id: 'msg', text: 'updated', commit: () => {
      assert.ok(withdrawn, 'committed before successor'); return false
    } }); return () => {}
  }, notice: state => notices.push(state.kind) }
  const generate = () => Array.fromAsync(interceptedStream(options,
    async () => ({ settings: { ...settings, streamMaxRetries: 0 }, transport: 'websocket' }), {},
    undefined, undefined, undefined, undefined, steering))
  for (const [events, code, withdraw] of [
    [[accepted], 'CODEX_RETRY_EXHAUSTED'],
    [[accepted, terminal, { type: 'error', error: { code: 'invalid_request_error', message: 'provider rejected request' } }], 'INVALID_REQUEST'],
    [[accepted, terminal, { type: 'response.output_text.delta', output_index: 0, delta: 'unsolicited successor' }], 'MALFORMED_RESPONSE'],
    [[accepted, incompleteTool], 'STREAM_CLOSED'],
    [[accepted, incompleteTool, { ...created, response: { id: 'stale' } }, snapshot('stale', 'stale text')], 'MALFORMED_RESPONSE', true],
  ]) {
    withdrawn = !!withdraw
    const count = sent.length
    install(deliver(created), s => queueMicrotask(() => { deliver(...events)(s); s.close(1000) }))
    const chunks = await generate()
    const finish = chunks.at(-1)
    assert.equal(finish.reason.kind, 'error')
    assert.equal(finish.reason.failure.code, code)
    assert.equal(finish.replayState, undefined)
    assert.ok(!chunks.some(c => c.type === 'block-end' && c.block.type === 'tool-call'))
    if (withdraw) {
      assert.equal(sent.length, count + 2)
      assert.ok(!chunks.some(c => c.text === 'stale text' || c.block?.text === 'stale text'))
    }
  }
  assert.deepEqual(notices, Array.from({ length: 5 }, () => ['sent', 'fallback']).flat())
})

test('a provider 5xx while awaiting a steered successor never replays a billed predecessor', async () => {
  const steering = { contains: () => false, listen(offer) {
    offer({ id: 'msg', text: 'updated', commit: () => assert.fail('committed before successor') }); return () => {}
  } }
  install(deliver({ type: 'response.created', response: { id: 'origin' } }), s => queueMicrotask(() => deliver(
    { type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'origin' } },
    { type: 'response.completed', response: { id: 'origin', output: [], usage: { total_tokens: 17 } } },
    { type: 'error', error: { code: 'server_error', status: 503, message: 'upstream service unavailable' } },
  )(s)))
  // Explicitly allow WS retry and SSE fallback so either would fail this fixture.
  const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport: 'auto' }), {},
    undefined, undefined, undefined, undefined, steering))
  assert.equal(chunks.at(-1).reason.failure.code, 'CODEX_REPLAY_BLOCKED')
  assert.equal(chunks.at(-1).reason.failure.status, 503)
  assert.deepEqual(chunks.filter(c => c.type === 'usage').map(c => c.usage.totalTokens), [17])
  assert.deepEqual(sent.map(s => s.body.type), ['response.create', 'response.steer'])
})

test('a fixed WS zero budget and cancellation during reconnect cannot send another frame', async () => {
  const control = new AbortController()
  install(s => s.close(), s => { s.close(); setImmediate(() => control.abort()) })
  const send = streamMaxRetries => Array.fromAsync(interceptedStream({ ...options, signal: control.signal },
    async () => ({ settings: { ...settings, streamMaxRetries }, transport: 'websocket' }), {}))
  assert.equal((await send(0)).at(-1).reason.failure.code, 'CODEX_RETRY_EXHAUSTED')
  assert.equal((await send(1)).at(-1).reason.kind, 'aborted')
  assert.equal(sent.length, 2)
})

test('auto: /compact, 70 minute sleep, first handshake fails, new socket replays only the new window', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const config = { ...settings, transport: 'auto' }
  const generate = messages => Array.fromAsync(interceptedStream({ ...options, messages },
    async () => ({ settings: config, transport: 'auto' }), {}))
  install(deliver(snapshot('before', 'ok')), deliver(compacted), deliver(snapshot('new', 'done')), deliver(snapshot('last', 'end')))
  await generate(options.messages)
  const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] })
  const result = await remoteSummary(config, { ...options, purpose: 'compaction', messages: [...options.messages, assistant('ok')] }, {})
  assert.equal(result.summary[0].codexWs.requestPath, 'ws-delta')
  assert.equal(sent[1].body.previous_response_id, 'before')
  t.mock.timers.tick(70 * 60_000)
  connections[0].close() // Service retired the old socket while the laptop was asleep.
  const Socket = globalThis.WebSocket
  let lost = 0
  globalThis.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args)
      if (!lost++) {
        // Fail synchronously with the scheduled open; open is not yet usable.
        queueMicrotask(() => this.dispatchEvent(new Event('error')))
      }
    }
  }
  const window = [{ role: 'user', source: { kind: 'compact-checkpoint' }, content: result.summary }, ...options.messages]
  const first = await generate(window)
  assert.equal(first.at(-1).replayState.response.codexWsPath, 'ws-retry')
  assert.equal(lost, 2)
  assert.equal(connections[0].readyState, 3)
  assert.equal(connections[1].readyState, 3)
  assert.equal(sent[2].body.generate, undefined)
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(sent[2].body.input, [...result.summary[0].codexWs.output, ...sent[0].body.input])
  await generate([...window, assistant('done'), ...options.messages])
  assert.equal(sent[3].body.previous_response_id, 'new')
  assert.deepEqual(sent[3].body.input, sent[0].body.input)
  assert.equal(sent.length, 4)
})

test('WS first: a compact retry and HTTP switch keep the exact trigger and set the chat fallback', async () => {
  const config = { ...settings, transport: 'auto', streamMaxRetries: 1 }
  const generate = messages => Array.fromAsync(interceptedStream({ ...options, messages },
    async () => ({ settings: config, transport: 'auto' }), {}))
  install(deliver(snapshot('initial', 'ok')), s => s.close(), s => s.close())
  const requests = []
  globalThis.fetch = async (_, init) => {
    requests.push(JSON.parse(init.body))
    const event = requests.length === 1 ? compacted : snapshot('http', 'ok')
    return new Response('data: ' + JSON.stringify(event) + '\n\n')
  }
  await generate(options.messages)
  const messages = [...options.messages, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }]
  const result = await remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {})
  assert.equal(result.summary[0].codexWs.requestPath, 'sse')
  assert.equal(sent[1].body.previous_response_id, 'initial')
  assert.equal(sent[2].body.previous_response_id, undefined)
  assert.deepEqual(requests[0].input, sent[2].body.input)
  assert.deepEqual(requests[0].input.at(-1), { type: 'compaction_trigger' })
  const answer = await generate([{ role: 'user', source: { kind: 'compact-checkpoint' }, content: result.summary }, ...options.messages])
  assert.equal(answer.at(-1).replayState.response.codexWsPath, 'sse')
  assert.equal(requests.length, 2)
  assert.equal(sent.length, 3)
})

test('a terminal snapshot alone cannot authorize a tool on either stream transport', async () => {
  const item = { type: 'function_call', call_id: 'c', name: 'sum', arguments: '{}' }
  const end = { type: 'response.completed', response: { id: 'tool', output: [item] } }
  for (const transport of ['websocket', 'sse']) {
    for (const confirmed of [false, true]) {
      const events = confirmed ? [{ type: 'response.output_item.done', item }, end] : [end]
      if (transport === 'websocket') install(deliver(...events))
      else globalThis.fetch = async () => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''))
      const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings, transport }), {}))
      const reason = chunks.at(-1).reason
      const calls = chunks.filter(c => c.type === 'block-end' && c.block.type === 'tool-call')
      assert.deepEqual(calls.map(c => c.block.id), confirmed ? ['c'] : [])
      if (confirmed) assert.equal(reason.kind, 'tool-calls')
      else assert.equal(reason.failure.code, 'MALFORMED_RESPONSE')
    }
  }
})

test('Codex thin completion keeps unindexed tool call IDs and partial_answer on the original socket', async () => {
  const tool = call_id => ({ type: 'function_call', call_id, name: 'lookup', arguments: '{}' })
  const partial = { ...snapshot('x', 'progress').response.output[0], id: 'x', phase: 'partial_answer' }
  const events = [partial, tool('a'), tool('b')].map(item => ({ type: 'response.output_item.done', item }))
  install(deliver(...events, { type: 'response.completed', response: { id: 'rust' } }), deliver(compacted))
  const config = { ...settings, transport: 'auto' }
  const chunks = await Array.fromAsync(interceptedStream(options, async () => ({ settings: config, transport: 'auto' }), {}))
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  const source = { ...options, kind: 'model', replayState: chunks.at(-1).replayState }
  const assistant = { role: 'assistant', source, content: chunks.filter(c => c.type === 'block-end').map(c => c.block) }
  const outputs = ['a', 'b'].map(toolCallId => ({ role: 'tool', toolCallId, content: [{ type: 'text', text: 'ok' }] }))
  const messages = [...options.messages, assistant, ...outputs]
  const full = buildCreateBody(config, { ...options, messages }, { transport: 'auto' })
  assert.equal(full.body.input[1].phase, 'partial_answer')
  const result = await remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {}, undefined, 'open')
  assert.equal(result.summary[0].codexWs.requestPath, 'ws-delta')
  assert.equal(sent[1].body.previous_response_id, 'rust')
  assert.deepEqual(sent[1].body.input, [...full.body.input.slice(-2), { type: 'compaction_trigger' }])
})

test('a different replay response ID vetoes an otherwise identical branch prefix', async () => {
  install(deliver(snapshot('wrong', 'ok')), deliver(snapshot('new', 'done')))
  await run()
  const next = extend('wrong', 'ok')
  await run({ ...next, precedingResponseId: 'right' })
  assert.equal(sent[1].body.previous_response_id, undefined)
  assert.deepEqual(sent[1].body.input, next.body.input)
})

test('identical encrypted checkpoints still advance on commit and retain the window after cold restart', async () => {
  const config = { ...settings, transport: 'auto' }
  const compact = messages => remoteSummary(config, { ...options, messages, purpose: 'compaction' }, {}, undefined, 'turn')
  const resume = result => ({ role: 'user', source: { kind: 'compact-checkpoint' }, content: structuredClone(result.summary) })
  install(deliver(compacted), deliver(compacted), deliver(snapshot('back', 'ok')))
  const one = await compact(options.messages)
  const two = await compact([resume(one), { role: 'assistant', content: [{ type: 'text', text: 'answered' }] }])
  assert.equal(two.summary[0].codexWs.windowNumber, 2)
  closeIdleSockets()
  await Array.fromAsync(interceptedStream({ ...options, messages: [resume(two), ...options.messages] },
    async () => ({ settings: config, transport: 'auto' }), {}))
  assert.deepEqual(sent.map(s => s.body.client_metadata['x-codex-window-id']), [0, 1, 2].map(i => `${thread}:${i}`))
  assert.ok(sent.every(s => s.body.previous_response_id === undefined && s.body.prompt_cache_key === thread))
  assert.doesNotMatch(JSON.stringify(sent[2].body), /windowNumber|codexWs|coveredAnswer/)
})

test('mixed indices and duplicate thin completions never grant incremental reuse', async () => {
  const item = { ...snapshot('first', 'ok').response.output[0], id: 'msg' }
  const done = { type: 'response.output_item.done', item }
  for (const events of [[done, done], [{ ...done, type: 'response.output_item.added', output_index: 0 }, done]]) {
    closeIdleSockets()
    install(deliver(...events, { type: 'response.completed', response: { id: 'first' } }), deliver(snapshot('last', 'ok')))
    await run(); await run(extend('first', 'ok'))
    assert.equal(sent.at(-1).body.previous_response_id, undefined)
  }
})

test('V2 rejects two distinct authoritative checkpoints and an oversized ciphertext without replay', async () => {
  const config = { ...settings, transport: 'auto' }
  const done = { type: 'response.output_item.done', item: checkpoint }
  const other = { ...checkpoint, encrypted_content: 'x'.repeat(120000) }
  const terminal = { type: 'response.completed', response: { id: 'c', output: [other] } }
  install(deliver(done, terminal), deliver(done, done, compacted), deliver(terminal))
  const compact = () => remoteSummary(config, { ...options, purpose: 'compaction' }, {}, undefined, 'turn', { selectionTokens: 5000 })
  await assert.rejects(compact(), /唯一/)
  await assert.rejects(compact(), /唯一/)
  await assert.rejects(compact(), /保留原历史/)
  assert.equal(sent.length, 3)
})

test('temporary fallback probes WS only on the next foreground request after cooldown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const config = { ...settings, streamMaxRetries: 0, transport: 'auto' }
  const verify = () => Array.fromAsync(interceptedStream(options, async () => ({ settings: config, transport: 'auto' }), {}))
  install(s => s.close(), deliver(compacted))
  const posts = []
  globalThis.fetch = async (_, init) => {
    posts.push(init)
    return new Response('data: ' + JSON.stringify(snapshot('http', 'ok')) + '\n\n')
  }
  await verify()
  t.mock.timers.tick(299999)
  await verify()
  assert.equal(connections.length, 1)
  assert.equal(posts.length, 2)
  for (const { body, headers } of posts) {
    const packet = JSON.parse(body)
    assert.equal(packet.prompt_cache_key, thread)
    assert.equal(packet.client_metadata['x-codex-turn-metadata'], headers['x-codex-turn-metadata'])
  }
  t.mock.timers.tick(1)
  const result = await remoteSummary(config, { ...options, purpose: 'compaction' }, {}, undefined, 'turn')
  assert.equal(result.summary[0].codexWs.requestPath, 'ws-new')
  assert.equal(connections.length, 2)
  assert.equal(sent[1].body.previous_response_id, undefined)
  assert.equal(sent[1].body.prompt_cache_key, thread)
})

test('idle prewarm outlives connectTimeoutMs while foreground claims remain bounded by connectTimeoutMs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const slow = { ...settings, connectTimeoutMs: 50, streamIdleTimeoutMs: 5000 }
  let warmSocket
  install(s => { warmSocket = s }, deliver(snapshot('ok', 'done')))
  const starting = prewarmSession(slow, startupOnly)
  await new Promise(setImmediate)
  t.mock.timers.tick(120)
  await new Promise(setImmediate)
  assert.equal(warmSocket.readyState, 1, 'idle warmup must not abort at connectTimeoutMs')
  warmSocket.message(warmDone)
  await starting
  await Array.fromAsync(runTransport(slow, 'auto', ready))
  assert.equal(sent[1].body.previous_response_id, 'warmed')
  // When foreground claims an in-flight warmup, wait is bounded by connectTimeoutMs from startup start.
  closeIdleSockets()
  let stalledSocket
  install(s => { stalledSocket = s }, deliver(snapshot('fresh', 'ok')))
  const stalled = prewarmSession(slow, startupOnly)
  await new Promise(setImmediate)
  const foreground = Array.fromAsync(runTransport(slow, 'auto', ready))
  t.mock.timers.tick(55)
  await Promise.all([stalled, foreground])
  assert.equal(stalledSocket.readyState, 3)
  assert.equal(sent.at(-1).body.previous_response_id, undefined)
})

test('unconfigured model aliases stream over standard SSE without inferred request controls', async () => {
  const config = resolveSettings({ baseURL: 'https://relay.invalid/v1', apiKey: 'test-only' })
  assert.equal(config.transport, 'sse')
  const posts = []
  globalThis.fetch = async (_, init) => {
    posts.push({ headers: init.headers, body: JSON.parse(init.body) })
    return new Response('data: ' + JSON.stringify(snapshot('std', 'ok')) + '\n\n')
  }
  for (const model of ['custom', 'gpt-6.3-astra']) {
    const chunks = await Array.fromAsync(interceptedStream({ ...options, model, maxTokens: 512, temperature: 0.1,
      tools: [{ name: 'sum', parameters: { type: 'object' } }] }, async () => ({ settings: config, transport: config.transport }), {}))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    const { body, headers } = posts.at(-1)
    assert.equal(body.model, model)
    assert.equal(body.stream, true)
    assert.deepEqual(body.reasoning, { summary: 'auto' })
    assert.equal(body.tools[0].name, 'sum')
    assert.equal(body.input.some(item => item.type === 'additional_tools'), false)
    assert.equal(headers['x-openai-internal-codex-responses-lite'], undefined)
    for (const key of ['max_output_tokens', 'temperature', 'text', 'stream_options']) assert.ok(!(key in body), key)
  }
  assert.equal(posts.length, 2)
})

test('Codex routing/exclusion headers and Responses Lite fallback negotiate once cleanly', async () => {
  const posts = []
  let remembered = false
  const config = { ...settings, responsesLite: true, transport: 'sse', rememberStandardResponses: () => { remembered = true } }
  globalThis.fetch = async (_, init) => {
    const body = JSON.parse(init.body)
    posts.push({ headers: init.headers, body })
    if (body.input.some(i => i.type === 'additional_tools')) {
      return Response.json({ error: { message: 'Unsupported input item type: additional_tools' } }, { status: 400 })
    }
    return new Response('data: ' + JSON.stringify(snapshot('std', 'ok')) + '\n\n')
  }
  const chunks = await Array.fromAsync(interceptedStream({
    ...options, model: 'gpt-6.3-astra', tools: [{ name: 'sum', parameters: { type: 'object' } }],
  }, async () => ({ settings: config, transport: 'sse' }), {}))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(remembered, true)
  assert.equal(posts.length, 2)
  assert.equal(posts[0].headers['x-codex-routing-hint'], 'model=gpt-6.3-astra')
  assert.equal(posts[0].headers['x-codex-exclude'], 'tools')
  assert.equal(posts[0].headers['x-codex-exclude-stream-fields'], 'delta.sequence_number,reasoning.added.encrypted_content')
  assert.equal(posts[0].headers['x-openai-internal-codex-responses-lite'], 'true')
  assert.equal(posts[1].headers['x-openai-internal-codex-responses-lite'], undefined)
  assert.equal(posts[1].body.tools[0].name, 'sum')
  assert.equal(posts[1].body.parallel_tool_calls, true)
})

test('header-only Lite rejection retries once over HTTP without putting a Unicode model in headers', async t => {
  const posts = [], model = '模型-一'
  const server = createServer(async (req, res) => {
    let json = ''
    for await (const chunk of req) json += chunk
    posts.push({ headers: req.headers, body: JSON.parse(json) })
    if (req.headers['x-openai-internal-codex-responses-lite']) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'Responses Lite is not supported' } }))
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify(snapshot('std', 'ok')) + '\n\n')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  let remembered = 0
  const config = { ...resolveSettings({ baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'test-only' }),
    transport: 'sse', responsesLite: true, streamMaxRetries: 0, requestMaxRetries: 0, unboundedConnectionRetries: false,
    rememberStandardResponses: () => { remembered++ } }
  const profile = { models: [{ id: model, reasoningEfforts: false }] }
  const chunks = await Array.fromAsync(interceptedStream({ ...options, model }, async () => ({ settings: config, transport: 'sse' }), { profile }))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(remembered, 1)
  assert.deepEqual(posts.map(p => p.headers['x-openai-internal-codex-responses-lite']), ['true', undefined])
  for (const { headers, body } of posts) {
    assert.equal(headers['x-codex-routing-hint'], undefined)
    assert.equal(body.model, model)
    assert.equal(body.reasoning, undefined)
    assert.equal(body.input.some(item => item.type === 'additional_tools'), false)
  }
})

test('WS rejection of a historical namespace rebuilds paired calls without Lite fields', async () => {
  const replayState = replayEnvelope({ ...settings, ...options }, [{ type: 'tool-call', codexWsNamespace: 'functions' }], 'r', true)
  const messages = [...options.messages, { role: 'assistant', source: { provider: options.provider, model: options.model, replayState },
    content: [{ type: 'tool-call', id: 'c1', name: 'sum', arguments: '{}' }] },
  { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '2' }] }]
  install(deliver({ type: 'error', status: 400, error: { message: 'Unknown parameter: input[1].namespace' } }),
    deliver(snapshot('std', 'ok')))
  const chunks = await Array.fromAsync(interceptedStream({ ...options, messages },
    async () => ({ settings: { ...settings, responsesLite: true }, transport: 'websocket' }), { profile: { models: [{ id: options.model, reasoningEfforts: false }] } }))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  const calls = sent.map(({ body }) => body.input.find(item => item.type === 'function_call'))
  assert.deepEqual(calls.map(item => item.namespace), ['functions', undefined])
  assert.deepEqual(calls[0], { ...calls[1], namespace: 'functions' })
  assert.equal(sent[1].body.input.at(-1).call_id, calls[1].call_id)
})
