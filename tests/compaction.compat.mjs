// Run with compat exec: real Cordis + DSH compaction transactions, no live model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply, inject } from '../lib/index.js'

assert.ok(process.env.DSH_CLI && process.env.DSH_HOME, 'Use dsh-plugin-tools compat exec')
const host = createRequire(process.env.DSH_CLI)
const hostModule = name => pathToFileURL(host.resolve(name)).href
const load = name => import(hostModule(name))
const { Context } = await load('@deepseek-ai/cordis')
const { deriveEventMessage } = await load('@deepseek-ai/dsh-session')
const { BlockAssembler, AssistantStreamAccumulator } = await load('@deepseek-ai/dsh-llm')
const ctx = new Context()
ctx.logger.exporter({ export({ type, args }) { if (type === 'error') console.error(...args) } })
const config = { provider: 'relay', model: 'demo', reasoningEffort: 'high', maxTokens: 8192, temperature: 0.2 }
const tools = [{ name: 'lookup', description: 'stable schema', parameters: { type: 'object', properties: {} } }]
const providers = ['relay', 'other-relay']
const route = { api: 'openai-responses' }
let handler, native = 0, pruned = 0
ctx.provide('webServer', { register(entry) { handler = entry.handler; return () => {} } })
ctx.provide('settings', { describe: () => providers.map(ns => ({ ns, value: route })) })
ctx.provide('connection', {})
ctx.provide('sessions', { flush() {} })
ctx.provide('sessionProjections', { register: async () => ({}) })
ctx.provide('llm', {
  listProviders: () => providers.map(id => ({ id })),
  listConfigurableProviders: () => providers.map(provider => ({ provider, settingsNs: provider, settingsPath: [] })),
  resolveModelInfo: async (_provider, model) => ({ context: { contextWindow: model === 'small' ? 80000 : 128000 } }),
})
ctx.provide('tokenMeter', {
  estimateMessage: () => 100,
  contextPressure: () => ({ contextWindow: 128000 }),
  measure: session => ({
    totalTokens: session.surface.replaceGeneration ? 200 : session.tokens ?? 116000,
    nodes: session.surface.nodes.map(seq => ({ seq, tokens: 30000, heuristicTokens: 30000 })),
  }),
})

// DSH Web isolates these services inside a preset, even from agent.ctx.get().
const { default: Loader } = await load('@deepseek-ai/cordis-plugin-loader')
const { default: Group } = await load('@deepseek-ai/cordis-plugin-group')
const { AgentPresetRegistry } = await load('@deepseek-ai/dsh-agent-preset-registry')
const { createScope, scopeTarget } = await load('@deepseek-ai/dsh-scope')
const loader = new Loader(ctx)
loader.builtins.group = Group
const live = new Map()
ctx.provide('agents', { list: () => [...live.values()], get: id => live.get(id),
  turnBoundaryOf: session => ({ openTurnStartSeq: session.openTurnStartSeq ?? null }) })
const presets = new AgentPresetRegistry(ctx, {})
const unregister = await presets.register({ id: 'standard', plugins: [{
  id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true, toolResultPruner: true },
  config: [
    { id: 'compaction-basic', name: hostModule('@deepseek-ai/dsh-compaction-basic'), config: { auto: false, retainTokens: 1 } },
    { id: 'tool-result-pruner', name: hostModule('@deepseek-ai/dsh-compaction-tool-result-pruner') },
  ],
}] })
const empty = await presets.register({ id: 'empty', plugins: [] })
async function createAgent(id) {
  const key = {}
  const scope = createScope(ctx, key)
  await presets.mount(scope.ctx, 'standard')
  const agent = { id, ctx: scope.ctx }
  live.set(id, agent)
  const carrier = scopeTarget({}, key)
  await ctx.serial(carrier, 'agent/created', { agent })
  return { agent, async close() {
    live.delete(id)
    await ctx.serial(carrier, 'agent/disposed', { agent })
    await scope.dispose()
  } }
}
const first = await createAgent('existing')
const engine = presets.serviceFor(first.agent, 'compaction')
const pruner = presets.serviceFor(first.agent, 'toolResultPruner')
assert.equal(ctx.get('compaction'), undefined)
assert.equal(first.agent.ctx.get('compaction'), undefined)
const text = (role, text) => ({ role, content: [{ type: 'text', text }] })
// Probe the native selection before installing the plugin. Some hosts keep the final answer outside the span.
const probe = owner(false, 1)
probe.session.surface.nodes = [0, 1]
Object.assign(probe.session.eventAt(1), { type: 'assistant/message', data: probe.session.eventAt(2).data })
engine.summarize = async () => ({ ...config, summary: [{ type: 'text', text: 'probe' }] })
const selection = await engine.compactNow(probe, new AbortController().signal)
const includesAnswer = selection !== null
if (includesAnswer) assert.deepEqual(selection.shadowedSeqs, [1])
const answeredEnd = includesAnswer ? 3 : 2
const original = engine.summarize = async () => { native++ }
const originalIfNeeded = engine.compactIfNeeded, originalRegion = engine.compactRegion, originalPressure = engine.compactPressure
const originalPrune = pruner.pruneSession = () => { pruned++ }
let baseURL = 'https://test.invalid/v1/responses'
const mount = (loadPlugin = apply) => ctx.plugin({ inject, apply: scope => loadPlugin(scope, {
  apiKey: 'offline-only', baseURL,
}) })
let plugin = mount()
await plugin
assert.notEqual(engine.summarize, original, 'existing Agent attached at plugin activation')
const attached = engine.summarize
const second = await createAgent('thread')
assert.equal(engine.summarize, attached, 'shared preset is wrapped only once')
await first.close()
assert.equal(engine.summarize, attached)
await presets.recompose(second.agent.ctx, 'empty')
ctx.emit('agent-preset/selected', 'thread', 'empty')
assert.equal(engine.summarize, original)
assert.equal(pruner.pruneSession, originalPrune)
await presets.recompose(second.agent.ctx, 'standard')
ctx.emit('agent-preset/selected', 'thread', 'standard')
assert.notEqual(engine.summarize, original)

function owner(active = false, expectedEnd = 2) {
  const log = [
    { type: 'system/message', data: { message: text('system', 'rules') } },
    { type: 'user/message', data: { ...text('user', 'task'), source: { kind: 'user' } } },
    { type: 'assistant/message', data: { message: text('assistant', 'history'.repeat(800)) } },
    { type: 'user/message', data: { ...text('user', 'tail'), source: { kind: 'user' } } },
  ].map((event, seq) => ({ ...event, seq }))
  const session = {
    id: 'thread', surface: { nodes: [0, 1, 2, 3], replaceGeneration: 0 },
    get seq() { return log.length },
    eventAt: seq => log[seq], requestHeader: () => ({ config, tools }), requestContext: () => ({ contextWindow: 128000 }), deriveEventMessage,
    deriveMessages() { return this.surface.nodes.map(seq => deriveEventMessage(log[seq])).filter(Boolean) },
    append(type, data, meta) {
      const event = { type, data, seq: log.length }
      log.push(event)
      if (meta?.surfaceOp) {
        assert.deepEqual(meta.surfaceOp, { op: 'replace', startSeq: 1, endSeq: expectedEnd })
        const end = this.surface.nodes.indexOf(expectedEnd)
        assert.ok(end > 0)
        this.surface = { nodes: [0, event.seq, ...this.surface.nodes.slice(end + 1)], replaceGeneration: 1 }
      }
      return event
    },
  }
  if (active) session.openTurnStartSeq = session.append('turn/start', { turn: 1 }).seq
  return { session, runMaintenance: fn => fn(new AbortController().signal) }
}
const tool = { type: 'function_call', call_id: 'lookup-1', name: 'lookup', arguments: '{}' }
function finishTool(session, pending = false) {
  const step = { turn: 1, step: 1 }
  const call = { type: 'tool-call', id: tool.call_id, name: tool.name, arguments: tool.arguments }
  const content = pending ? [call, { ...call, id: 'lookup-2' }] : [call]
  const assistant = session.append('assistant/message', { ...step, message: { role: 'assistant', content } })
  const result = session.append('tool/result', { ...step, message: { ...text('tool', '42'), toolCallId: tool.call_id } })
  session.surface.nodes.push(assistant.seq, result.seq)
  session.append('step/end', step)
}
async function saveSettings(patch) {
  const data = JSON.stringify({ provider: 'relay', ...patch })
  const res = { setHeader() {}, end(value) { this.body = JSON.parse(value) } }
  await handler({ method: 'POST', on(name, fn) {
    if (name === 'data') fn(Buffer.from(data))
    if (name === 'end') fn()
  } }, res)
  assert.equal(res.statusCode, 200, JSON.stringify(res.body))
  const other = res.body.providers.find(p => p.provider === 'other-relay')
  assert.equal(other.remoteCompact, false)
  assert.equal(other.postTurnCompactPercent, undefined)
  assert.equal(other.asyncCompact, undefined)
  return res.body.providers.find(p => p.provider === 'relay')
}
async function enable(remoteCompact, transport = 'sse', enabled = true, postTurnCompactPercent, asyncCompact = false, asyncCompactPercent) {
  const row = await saveSettings({ enabled, transport, remoteCompact, postTurnCompactPercent, asyncCompact, asyncCompactPercent })
  if (enabled && !row.modelSettings?.[config.model]?.responsesLite) {
    await saveSettings({ model: config.model, settings: { responsesLite: true } })
  }
  assert.equal(row.remoteCompact, remoteCompact)
}
function watchProgress(sessionId, compaction) {
  const data = []
  const url = '/codex-ws/state?' + new URLSearchParams({ sessionId, provider: 'relay', compaction })
  const res = { setHeader() {}, once() {}, end() {}, write(chunk) { data.push(chunk.trim().slice(6)) } }
  return handler({ method: 'GET', headers: { accept: 'text/event-stream' }, url }, res).then(() => data)
}
const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
const requests = []
const replies = []
const fetch = globalThis.fetch
const previousWS = globalThis.WebSocket
let server
globalThis.fetch = async (url, init) => {
  requests.push({ url, body: JSON.parse(init.body), session: init.headers['session-id'], thread: init.headers['thread-id'],
    turnState: init.headers['x-codex-turn-state'] })
  assert.equal(init.headers.authorization, 'Bearer offline-only')
  const response = replies.shift()
  assert.ok(response, 'unexpected request')
  return response
}
const stream = (...events) => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''))
const completed = output => ({ type: 'response.completed', response: { status: 'completed', output } })
const signal = AbortSignal.timeout(8000)
try {
  await enable(true)
  const manual = owner()
  assert.deepEqual(pruner.pruneSession(manual.session), { pruned: [], charsRemoved: 0 })
  const progress = await watchProgress('thread', 'command-1')
  const other = await watchProgress('other', 'command-1')
  const usage = { input_tokens: 12000, input_tokens_details: { cached_tokens: 10500, cache_write_tokens: 500 }, output_tokens: 80 }
  replies.push(stream({ type: 'response.output_item.done', item: checkpoint }, { ...completed([]), usage }))
  const manualResult = await engine.compactNow(manual, signal, 'command-1')
  const stored = manual.session.eventAt(manualResult.summarySeq).data
  assert.equal(stored.summary[0].codexWs.requestPath, 'sse')
  assert.deepEqual(stored.usage, { inputTokens: 1000, outputTokens: 80, cacheReadTokens: 10500, cacheWriteTokens: 500, totalTokens: 12080 })
  assert.deepEqual(progress, ['false', 'true', 'false'])
  assert.deepEqual(other, ['false'])
  assert.deepEqual(requests[0].body.input.at(-1), { type: 'compaction_trigger' })
  const thread = requests[0].body.prompt_cache_key
  assert.match(thread, /^cws_[A-Za-z0-9_-]{43}$/)
  assert.notEqual(thread, 'thread')
  const manualMeta = JSON.parse(requests[0].body.client_metadata['x-codex-turn-metadata'])
  assert.deepEqual(manualMeta.compaction, { trigger: 'manual', reason: 'user_requested',
    implementation: 'responses_compaction_v2', phase: 'standalone_turn', strategy: 'memento' })
  assert.equal(requests[0].body.max_output_tokens, undefined)
  assert.equal(requests[0].body.temperature, undefined)
  assert.deepEqual([requests[0].session, requests[0].thread], [thread, thread])
  const { session } = manual
  const messages = JSON.parse(JSON.stringify(session.surface.nodes.map(i => deriveEventMessage(session.eventAt(i)))))
  await enable(false)
  replies.push(stream(completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }])))
  const reply = ctx.waterfall('llm/stream', { ...config, sessionId: session.id, tools, messages, signal }, () => assert.fail('native replay'))
  const chunks = await Array.fromAsync(reply)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(requests[1].body.prompt_cache_key, requests[0].body.prompt_cache_key)
  assert.deepEqual(requests[1].body.input[0], requests[0].body.input[0])
  assert.deepEqual(requests[1].body.input.slice(1).map(i => i.type === 'compaction' ? i : i.content[0].text), ['rules', 'task', checkpoint, 'tail'])
  await engine.summarize({}, manual)
  pruner.pruneSession(session)
  assert.deepEqual([native, pruned], [1, 1])
  await enable(true)
  const pressure = owner(true)
  const window = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'kept' }] }, checkpoint]
  replies.push(Response.json({ error: { message: 'Unsupported compaction_trigger' } }, { status: 400 }),
    Response.json({ object: 'response.compaction', output: window }))
  const result = await engine.compactIfNeeded(pressure, 'pressure', signal)
  assert.equal(requests.at(-1).url, 'https://test.invalid/v1/responses/compact')
  const fallback = requests.at(-1)
  assert.deepEqual([fallback.body.prompt_cache_key, fallback.session, fallback.thread], [thread, thread, thread])
  assert.deepEqual(fallback.body.input.map(i => i.content[0].text), requests.at(-2).body.input.slice(1, -1).map(i => i.content[0].text))
  assert.equal(fallback.body.tools[0].name, 'lookup')
  assert.deepEqual(fallback.body.tools, requests[0].body.input[0].tools[0].tools)
  assert.deepEqual(fallback.body.reasoning, { effort: 'high', summary: 'auto' })
  assert.equal(fallback.body.input[0].role, 'developer')
  assert.equal(fallback.body.input[0].content[0].text, 'rules')
  assert.deepEqual(result.summary[0].codexWs.output, window)
  const overflow = owner(true)
  replies.push(stream(completed([])))
  await assert.rejects(engine.compactIfNeeded(overflow, 'context-overflow', signal), /加密检查点/)
  assert.deepEqual(overflow.session.surface.nodes, [0, 1, 2, 3])
  assert.deepEqual([native, pruned, requests.length], [1, 1, 5])
  // The same preset still delegates both services for unselected and unrelated providers.
  for (const provider of ['other-relay', 'native-only']) {
    const untouched = owner()
    untouched.session.requestHeader = () => ({ config: { ...config, provider } })
    await engine.summarize({}, untouched)
    pruner.pruneSession(untouched.session)
  }
  assert.deepEqual([native, pruned, requests.length], [3, 3, 5])
  await enable(true, 'websocket', false)
  const off = owner()
  await engine.summarize({}, off)
  pruner.pruneSession(off.session)
  assert.equal(await ctx.waterfall('llm/stream', { ...config, messages, signal }, () => 'native'), 'native')
  assert.deepEqual([native, pruned, requests.length], [4, 4, 5], 'off bypasses compression, pruning and checkpoint replay')
  // The plugin owns 90% pressure only on selected routes. An explicit region stays exact.
  await enable(true)
  const below = owner(true)
  below.session.tokens = 115199
  const count = requests.length
  assert.equal(await engine.compactIfNeeded(below, 'pressure', signal), null)
  const pending = owner(true)
  finishTool(pending.session, true)
  assert.equal(await engine.compactIfNeeded(pending, 'pressure', signal), null)
  assert.equal(requests.length, count)
  replies.push(stream(completed([checkpoint])))
  await ctx.waterfall('agent/pre-step', { agent: below, step: 1, messages: [text('user', 'next')] },
    () => engine.compactIfNeeded(below, 'pressure', signal))
  assert.equal(requests.length, count + 1, 'pending input reaches the limit')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body), /next|tail/)
  for (const kind of ['explicit', 'context-overflow', 'at-limit', 'oversized']) {
    const scoped = owner(true, kind === 'explicit' ? 3 : 6)
    finishTool(scoped.session)
    if (kind === 'at-limit') scoped.session.tokens = 115200
    if (kind === 'oversized') {
      scoped.session.tokens = 130000
      scoped.session.eventAt(6).data.message.content[0].text = 'x'.repeat(40000)
    }
    replies.push(stream(completed([checkpoint])))
    if (kind === 'explicit') await engine.compactRegion(1, 3, scoped, signal)
    else await engine.compactIfNeeded(scoped, kind === 'context-overflow' ? kind : 'pressure', signal)
    const input = requests.at(-1).body.input
    assert.equal(input.some(i => i.type === 'function_call'), kind !== 'explicit', kind)
    if (kind === 'oversized') {
      assert.deepEqual(input.at(-2), { type: 'function_call_output', call_id: tool.call_id,
        output: 'Output exceeded the available model context and was truncated' })
      assert.equal(scoped.session.eventAt(6).data.message.content[0].text.length, 40000)
    }
    assert.equal(scoped.session.surface.nodes.length, kind === 'explicit' ? 4 : 2)
  }
  // Finish a real preset-backed idle transaction. Never wake an Agent for compaction.
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const fire = async (tokens, provider = 'relay', kind = 'completed', queued = false) => {
    const { session, runMaintenance } = owner(false, answeredEnd)
    const source = { ...config, replayState: { response: { codexWsPath: 'sse' } } }
    Object.assign(session.eventAt(3), { type: 'assistant/message', data: { turn: 1, message: { ...text('assistant', 'done'), source } } })
    session.tokens = tokens
    Object.assign(second.agent, { session, runMaintenance, status: 'idle', model: { current: () => ({ ...config, provider }) },
      inbox: { nextTurn: queued ? [{}] : [], nextStep: [] } })
    ctx.emit('session/event', session, session.append('turn/end', { turn: 1, reason: { kind } }))
    await tick()
    return session
  }
  const idleBefore = requests.length
  await fire(116000)
  await enable(true, 'sse', true, 65)
  await fire(83199)
  await fire(110000, 'relay', 'aborted')
  await fire(110000, 'relay', 'completed', true)
  const switched = await fire(110000, 'other-relay')
  await engine.summarize({}, second.agent)
  pruner.pruneSession(switched)
  assert.deepEqual([native, pruned, requests.length], [5, 5, idleBefore], 'stale header does not route a switched Agent')
  // post_turn compaction must reuse the completed turn's turn_id and x-codex-turn-state.
  const turnOwned = owner(true, answeredEnd)
  const turnStartSeq = turnOwned.session.openTurnStartSeq
  second.agent.session = turnOwned.session
  const firstReply = stream(completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }]))
  firstReply.headers.set('x-codex-turn-state', 'sticky-post-turn')
  replies.push(firstReply, stream(completed([checkpoint])))
  const turnChunks = await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, sessionId: 'thread', tools,
    messages: turnOwned.session.deriveMessages(), signal }, () => assert.fail('native chat')))
  const turnResponse = turnChunks.at(-1).replayState.response
  const turnMeta = JSON.parse(requests.at(-1).body.client_metadata['x-codex-turn-metadata'])
  turnOwned.session.openTurnStartSeq = null
  Object.assign(turnOwned.session.eventAt(3), { type: 'assistant/message',
    data: { turn: 1, message: { ...text('assistant', 'done'), source: { ...config, replayState: { response: turnResponse } } } } })
  turnOwned.session.tokens = 83200
  Object.assign(second.agent, turnOwned, { status: 'idle', model: { current: () => config }, inbox: { nextTurn: [], nextStep: [] } })
  ctx.emit('session/event', turnOwned.session, turnOwned.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  await tick()
  await tick()
  assert.equal(turnStartSeq, 4)
  assert.equal(requests.length, idleBefore + 2)
  assert.equal(turnOwned.session.surface.replaceGeneration, 1)
  assert.equal(turnOwned.session.eventAt(turnOwned.session.seq - 1).type, 'compaction/end')
  assert.equal(turnOwned.session.eventAt(3).data.message.content[0].text, 'done')
  assert.equal(turnOwned.session.surface.nodes.length, includesAnswer ? 2 : 3)
  const meta = JSON.parse(requests.at(-1).body.client_metadata['x-codex-turn-metadata'])
  assert.equal(meta.compaction.phase, 'post_turn')
  assert.equal(meta.compaction.trigger, 'auto')
  assert.equal(meta.turn_id, turnMeta.turn_id, 'post_turn keeps the completed turn_id')
  assert.equal(requests.at(-1).turnState, 'sticky-post-turn', 'post_turn preserves x-codex-turn-state')
  for (const reason of ['inbox', 'switch', 'setting']) {
    const delayed = Promise.withResolvers()
    replies.push(delayed.promise)
    const interrupted = await fire(90000)
    assert.equal(interrupted.eventAt(interrupted.seq - 1).type, 'compaction/start')
    if (reason === 'setting') await enable(false)
    else ctx.emit('session/event', interrupted, interrupted.append(reason === 'switch' ? 'model/selection' : 'agent/inbox/spliced', {}))
    await tick()
    assert.equal(interrupted.eventAt(interrupted.seq - 1).type, 'compaction/end')
    delayed.resolve(stream(completed([checkpoint])))
    await tick()
    assert.equal(interrupted.surface.replaceGeneration, 0)
  }
  await enable(true, 'sse', true, 0)
  delete second.agent.model
  delete second.agent.session
  assert.equal(replies.length, 0)
  // WS context includes the answer, but only the native selection may be replaced.
  await enable(true, 'websocket')
  const { WebSocketServer } = host('ws')
  server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/v1/responses' })
  await once(server, 'listening')
  baseURL = 'http://127.0.0.1:' + server.address().port + '/v1/responses'
  const frames = [], sockets = [], clients = []
  let output = [{ type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'kept answer' }] }]
  server.on('connection', (socket, req) => {
    sockets.push(socket)
    socket.on('message', raw => {
      const frame = JSON.parse(raw)
      frames.push(frame)
      assert.equal(req.headers['session-id'], thread)
      assert.equal(req.headers['x-codex-beta-features'], 'remote_compaction_v2')
      assert.equal(req.headers['thread-id'], frame.prompt_cache_key)
      const event = completed(frame.input.at(-1).type === 'compaction_trigger' ? [checkpoint] : output)
      event.response.id = 'reply-' + frames.length
      if (frame.client_metadata) socket.send(JSON.stringify({ type: 'response.metadata',
        headers: { 'x-codex-turn-state': 'route-' + frames.length } }))
      socket.send(JSON.stringify({ type: 'response.created', response: { id: event.response.id } }))
      event.response.output.forEach((item, output_index) => socket.send(JSON.stringify({ type: 'response.output_item.done', output_index, item })))
      socket.send(JSON.stringify(event))
    })
  })
  globalThis.WebSocket = class extends previousWS {
    constructor(...args) { super(...args); clients.push(this) }
  }
  async function reinstall(label) {
    await plugin.dispose()
    assert.equal(engine.summarize, original)
    const replacement = await import('../lib/index.js?' + label)
    plugin = mount(replacement.apply)
    await plugin
    assert.notEqual(engine.summarize, original)
  }
  await reinstall('loopback')
  for (const cold of [false, true]) {
    const idle = owner(false, answeredEnd)
    const history = idle.session.deriveMessages().slice(0, -1)
    const chat = await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, sessionId: 'thread', tools, messages: history, signal },
      () => assert.fail('native chat')))
    assert.equal(chat.at(-1).reason.kind, 'stop')
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    for (const [time, chunk] of chat.entries()) assembler.push(accumulator.push({ time, chunk }).chunk)
    const answer = JSON.parse(JSON.stringify(assembler.message({
      provider: config.provider, model: config.model, replayState: assembler.replayState,
    })))
    assert.equal(answer.source.replayState.response.codexWsBinding.length, 64)
    Object.assign(idle.session.eventAt(3), { type: 'assistant/message', data: { message: answer } })
    const before = frames.at(-1)
    if (cold) {
      const closed = once(clients.at(-1), 'close', { signal })
      sockets.at(-1).close(1000)
      await closed
    }
    // First model operation after a fresh module import is /compact, without a warmup.
    await reinstall(cold ? 'reconnected' : 'reinstalled')
    const result = await engine.compactNow(idle, signal, 'manual-ws')
    assert.equal(sockets.length, cold ? 2 : 1)
    assert.equal(frames.length, cold ? 4 : 2)
    const coldPath = includesAnswer ? 'ws-new' : 'ws-restored'
    assert.equal(result.summary[0].codexWs.requestPath, cold ? coldPath : 'ws-delta')
    const trigger = { type: 'compaction_trigger' }
    const { client_metadata, ...triggerBody } = frames.at(-1)
    const { client_metadata: _bcm, ...beforeBase } = before
    assert.equal(triggerBody.stream, true)
    assert.equal(JSON.parse(client_metadata['x-codex-turn-metadata']).compaction.phase, 'standalone_turn')
    assert.deepEqual(triggerBody, cold ? { ...beforeBase, input: [...before.input, ...output, trigger] }
      : { ...beforeBase, input: [trigger], previous_response_id: 'reply-1' })
    if (includesAnswer) assert.equal(idle.session.surface.nodes.length, 2)
    else assert.equal(idle.session.deriveMessages().at(-1), answer)
    assert.deepEqual(idle.session.deriveMessages()[1].content.find(b => b.codexWs).codexWs.output, [before.input[2], checkpoint])
  }
  // V2 must use and replace the same balanced history, including the last tool pair.
  await enable(true, 'auto')
  frames.length = 0
  const active = owner(true, 6)
  second.agent.session = active.session
  const sample = async () => Array.fromAsync(ctx.waterfall('llm/stream', { ...config, sessionId: 'thread', tools,
    messages: active.session.deriveMessages(), signal }, () => assert.fail('unexpected native request')))
  output = [tool]
  await sample()
  finishTool(active.session)
  const installed = await engine.compactIfNeeded(active, 'pressure', signal)
  assert.deepEqual(installed.shadowedSeqs, [1, 2, 3, 5, 6])
  assert.equal(installed.summary[0].codexWs.requestPath, 'ws-delta')
  assert.equal(active.session.surface.nodes.length, 2)
  output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }]
  await sample()
  const [sampling, compact, after] = frames
  assert.equal(frames.length, 3)
  assert.equal(compact.previous_response_id, 'reply-1')
  assert.deepEqual(compact.input, [{ type: 'function_call_output', call_id: tool.call_id, output: '42' }, { type: 'compaction_trigger' }])
  assert.equal(after.previous_response_id, undefined)
  assert.deepEqual(after.input, [sampling.input[0], sampling.input[1], ...installed.summary[0].codexWs.output])
  assert.equal(new Set(frames.map(f => f.client_metadata.turn_id)).size, 1)
  assert.deepEqual(frames.map(f => f.client_metadata['x-codex-turn-state']), [undefined, 'route-1', 'route-1'])
  assert.deepEqual(frames.map(f => f.client_metadata['x-codex-window-id']), [thread + ':0', thread + ':0', thread + ':1'])
  assert.equal(JSON.parse(compact.client_metadata['x-codex-turn-metadata']).compaction.phase, 'mid_turn')
  await enable(true, 'sse')
  // A switch uses a different DSH path than normal pressure. The old model compacts
  // with the previous tools and identity; the target model sees the new window once.
  const destination = { config: { ...config, model: 'small' }, tools }
  const downshift = owner(true)
  downshift.session.tokens = 71999
  assert.equal(await engine.compactPressure(downshift, destination, signal, true), null)
  downshift.session.tokens++
  replies.push(stream(completed([checkpoint])))
  await engine.compactPressure(downshift, destination, signal, true)
  const old = requests.at(-1).body
  assert.equal(old.model, config.model)
  assert.equal(old.reasoning.context, 'all_turns')
  assert.equal(old.prompt_cache_key, thread)
  assert.equal(JSON.parse(old.client_metadata['x-codex-turn-metadata']).compaction.reason, 'model_downshift')
  downshift.session.toolHistory = () => ({})
  second.agent.session = downshift.session
  const ask = async extra => {
    replies.push(stream(completed(output)))
    const result = await Array.fromAsync(ctx.waterfall('llm/stream', { ...destination.config, tools, signal,
      sessionId: 'thread', messages: downshift.session.deriveMessages(), ...extra }, () => assert.fail('native')))
    assert.equal(result.at(-1).reason.kind, 'stop')
    return requests.at(-1).body
  }
  const main = await ask({ toolHistory: {} })
  assert.equal(main.model, 'small')
  assert.equal(main.reasoning?.context, undefined, 'a new model does not inherit Lite from the compacted model')
  assert.equal(main.prompt_cache_key, thread)
  assert.equal(main.input.filter(item => item.type === 'compaction').length, 1)
  for (const extra of [{}, { purpose: 'session-title' }, { purpose: 'compaction' }]) {
    const other = await ask(extra)
    assert.notEqual(other.prompt_cache_key, thread)
    assert.equal(other.input.some(item => item.type === 'compaction'), false)
  }
  assert.equal((await ask({ toolHistory: {} })).prompt_cache_key, thread)
  // Prepare an exact closed prefix while the stream is running, then leave new tool pairs outside it.
  await enable(true, 'sse', true, 0, true)
  for (const variant of ['pressure', 'edit', 'manual', 'below', 'disabled', 'rejected']) {
    const idle = variant === 'manual'
    const subject = owner(!idle, variant === 'edit' ? 6 : 3)
    const { session } = subject
    // Keep exactly the prepared prefix selectable when a new surface node arrives.
    const waitingUser = idle && includesAnswer ? session.eventAt(3).data : undefined
    if (waitingUser) Object.assign(session.eventAt(3), { type: 'assistant/message', data: { message: text('assistant', 'new answer') } })
    Object.assign(second.agent, subject, { status: 'running', model: { current: () => config } })
    session.tokens = variant === 'below' ? 83199 : 83200
    const before = requests.length, background = Promise.withResolvers()
    replies.push(stream({ type: 'response.created', response: { id: 'original' } }, completed(output)))
    if (variant !== 'below') replies.push(background.promise)
    const chunks = await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, tools, signal, sessionId: 'thread',
      messages: session.deriveMessages() }, () => assert.fail('native chat')))
    assert.equal(chunks.at(-1).reason.kind, 'stop', 'foreground never awaits a candidate')
    await tick()
    assert.equal(requests.length - before, variant === 'below' ? 1 : 2, variant)
    if (variant === 'below') continue
    assert.equal(requests.at(-1).body.input.at(-1).type, 'compaction_trigger')
    assert.equal(requests.at(-1).body.prompt_cache_key, requests[before].body.prompt_cache_key)
    assert.equal(requests.at(-1).body.client_metadata.turn_id, requests[before].body.client_metadata.turn_id)
    if (variant === 'disabled') {
      await enable(false)
      background.resolve(stream(completed([checkpoint])))
      await tick()
      assert.equal(session.surface.replaceGeneration, 0)
      await enable(true, 'sse', true, 0, true)
      continue
    }
    if (idle) {
      const tail = waitingUser ? session.append('user/message', waitingUser)
        : session.append('assistant/message', { message: text('assistant', 'new answer') })
      session.surface.nodes.push(tail.seq)
      second.agent.status = 'idle'
    } else finishTool(session)
    session.tokens = 116000
    const invalid = variant === 'edit' || variant === 'rejected'
    if (variant === 'edit') session.eventAt(1).data.content[0].text = 'edited prompt'
    if (invalid) replies.push(stream(completed([checkpoint])))
    const pending = idle ? engine.compactNow(second.agent, signal) : engine.compactIfNeeded(second.agent, 'pressure', signal)
    await tick()
    if (!invalid) assert.equal(requests.length - before, 2, 'join outstanding request')
    background.resolve(variant === 'rejected' ? Response.json({ error: { message: 'Unsupported compaction_trigger' } }, { status: 400 })
      : stream(completed([{ ...checkpoint, encrypted_content: 'prepared-' + variant }])))
    const result = await pending
    assert.equal(requests.length - before, invalid ? 3 : 2)
    assert.equal(!!result.summary[0].codexWs.prepared, !invalid, variant)
    assert.equal(result.summary[0].codexWs.output.at(-1).encrypted_content, invalid ? 'opaque' : 'prepared-' + variant)
    assert.deepEqual(result.shadowedSeqs, variant === 'edit' ? [1, 2, 3, 5, 6] : [1, 2, 3])
    assert.equal(session.surface.nodes.length, idle ? 3 : variant === 'edit' ? 2 : 4)
  }
  // Custom asyncCompactPercent (e.g. 75% of 128000 = 96000) controls the background trigger threshold.
  await enable(true, 'sse', true, 0, true, 75)
  for (const [tokens, expectedBg] of [[95999, 0], [96000, 1]]) {
    const subject = owner(true, 3)
    Object.assign(second.agent, subject, { status: 'running', model: { current: () => config } })
    subject.session.tokens = tokens
    const before = requests.length
    replies.push(stream({ type: 'response.created', response: { id: 'custom-thresh' } }, completed(output)))
    if (expectedBg) replies.push(stream(completed([checkpoint])))
    await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, tools, signal, sessionId: 'thread',
      messages: subject.session.deriveMessages() }, () => assert.fail('native chat')))
    await tick()
    assert.equal(requests.length - before, 1 + expectedBg, `custom asyncCompactPercent 75 at ${tokens} tokens`)
  }
  // In auto (WS-first) mode, asyncCompact runs in background over HTTP/SSE carrying foreground
  // turn_id + x-codex-turn-state, and post_turn adopts it even after extra tool steps.
  await enable(true, 'auto', true, 65, true, 65)
  const multi = owner(true, includesAnswer ? 8 : 6)
  const { session: ms } = multi
  Object.assign(second.agent, multi, { status: 'running', model: { current: () => config }, inbox: { nextTurn: [], nextStep: [] } })
  ms.tokens = 83200
  const wsBefore = frames.length, httpBefore = requests.length
  const bgDone = Promise.withResolvers()
  replies.push(bgDone.promise)
  output = [tool]
  await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, tools, signal, sessionId: 'thread',
    messages: ms.deriveMessages() }, () => assert.fail('native ws')))
  await tick()
  assert.equal(frames.length, wsBefore + 1, 'foreground ran over WS')
  assert.equal(requests.length, httpBefore + 1, 'asyncCompact ran over HTTP/SSE, not a second WS')
  assert.equal(requests.at(-1).body.client_metadata.turn_id, frames.at(-1).client_metadata.turn_id)
  assert.equal(JSON.parse(requests.at(-1).body.client_metadata['x-codex-turn-metadata']).context_window_id,
    JSON.parse(frames.at(-1).client_metadata['x-codex-turn-metadata']).context_window_id, 'background compaction inherits foreground context_window_id')
  assert.equal(requests.at(-1).turnState, 'route-' + frames.length)
  finishTool(ms)
  bgDone.resolve(stream(completed([{ ...checkpoint, encrypted_content: 'bg-auto-checkpoint' }])))
  await tick()
  const finalNode = ms.append('assistant/message', { turn: 1,
    message: { ...text('assistant', 'all done'), source: { ...config, replayState: { response: { codexWsPath: 'ws-new' } } } } })
  ms.surface.nodes.push(finalNode.seq)
  ms.openTurnStartSeq = null
  second.agent.status = 'idle'
  ctx.emit('session/event', ms, ms.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
  await tick()
  await tick()
  assert.equal(requests.length, httpBefore + 1, 'post_turn adopted prepared prefix + spliced tool suffix without a second request')
  assert.equal(frames.length, wsBefore + 1)
  const adopted = ms.deriveMessages()[1].content.find(b => b.codexWs).codexWs
  assert.equal(adopted.prepared, true)
  assert.deepEqual(adopted.output.map(i => i.type), [
    'message', 'message', 'compaction', 'function_call', 'function_call_output', ...(includesAnswer ? ['message'] : []),
  ])
  if (includesAnswer) assert.deepEqual(adopted.output.at(-1), {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'all done' }],
  })
  else assert.equal(ms.deriveMessages().at(-1), finalNode.data.message)
  assert.equal(adopted.output[2].encrypted_content, 'bg-auto-checkpoint')
  assert.equal(replies.length, 0)
} finally {
  globalThis.fetch = fetch
  globalThis.WebSocket = previousWS
  await plugin.dispose()
  if (server) {
    for (const socket of server.clients) socket.terminate()
    await new Promise(resolve => server.close(resolve))
  }
}
assert.equal(engine.summarize, original)
assert.equal(engine.compactIfNeeded, originalIfNeeded)
assert.equal(engine.compactRegion, originalRegion)
assert.equal(engine.compactPressure, originalPressure)
assert.equal(pruner.pruneSession, originalPrune)
await second.close()
await unregister()
await empty()
console.log('DSH isolated presets, manual, balanced mid-turn V2, pressure, overflow, WS hot reinstall and cold restore passed')
