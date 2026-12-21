// Run with compat exec: real Cordis + DSH compaction transactions, no live model.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply, inject } from '../lib/index.js'

assert.ok(process.env.DSH_CLI && process.env.DSH_HOME, 'Use dsh-plugin-tools compat exec')
const host = createRequire(process.env.DSH_CLI)
const hostModule = name => pathToFileURL(host.resolve(name)).href
const load = name => import(hostModule(name))
const { Context } = await load('@deepseek-ai/cordis')
const { deriveEventMessage } = await load('@deepseek-ai/dsh-session')
const ctx = new Context()
ctx.logger.exporter({ export({ type, args }) { if (type === 'error') console.error(...args) } })
const config = { provider: 'relay', model: 'demo', maxTokens: 8192, temperature: 0.2 }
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
  resolveModelInfo: async () => ({ context: { contextWindow: 128000 } }),
})
ctx.provide('tokenMeter', {
  estimateMessage: () => 100,
  measure: session => ({
    totalTokens: session.surface.replaceGeneration ? 200 : 120000,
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
ctx.provide('agents', { list: () => [...live.values()], get: id => live.get(id) })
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
const original = engine.summarize = async () => { native++ }
const originalPrune = pruner.pruneSession = () => { pruned++ }
const plugin = ctx.plugin({ inject, apply: scope => apply(scope, {
  apiKey: 'offline-only', baseURL: 'https://test.invalid/v1/responses',
}) })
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

const text = (role, text) => ({ role, content: [{ type: 'text', text }] })
function owner(active = false) {
  const log = [
    { type: 'system/message', data: { message: text('system', 'rules') } },
    { type: 'user/message', data: text('user', 'task') },
    { type: 'assistant/message', data: { message: text('assistant', 'history'.repeat(800)) } },
    { type: 'user/message', data: text('user', 'tail') },
  ].map((event, seq) => ({ ...event, seq }))
  const session = {
    id: 'thread', surface: { nodes: [0, 1, 2, 3], replaceGeneration: 0 },
    get seq() { return log.length },
    eventAt: seq => log[seq], requestHeader: () => ({ config }), deriveEventMessage,
    deriveMessages() { return this.surface.nodes.map(seq => deriveEventMessage(log[seq])).filter(Boolean) },
    append(type, data, meta) {
      const event = { type, data, seq: log.length }
      log.push(event)
      if (meta?.surfaceOp) {
        assert.deepEqual(meta.surfaceOp, { op: 'replace', startSeq: 1, endSeq: 2 })
        this.surface = { nodes: [0, event.seq, 3], replaceGeneration: 1 }
      }
      return event
    },
  }
  if (active) session.append('turn/start', { turn: 1 })
  return { session, runMaintenance: fn => fn(new AbortController().signal) }
}
async function enable(remoteCompact, transport = 'sse') {
  const data = JSON.stringify({ provider: 'relay', transport, remoteCompact })
  const res = { setHeader() {}, end(value) { this.body = JSON.parse(value) } }
  await handler({ method: 'POST', on(name, fn) {
    if (name === 'data') fn(Buffer.from(data))
    if (name === 'end') fn()
  } }, res)
  assert.equal(res.statusCode, 200, JSON.stringify(res.body))
  assert.equal(res.body.providers.find(p => p.provider === 'relay').remoteCompact, remoteCompact)
  assert.equal(res.body.providers.find(p => p.provider === 'other-relay').remoteCompact, false)
}
function watchProgress(sessionId, compaction) {
  const data = []
  const url = '/codex-ws/state?' + new URLSearchParams({ sessionId, compaction })
  const res = { setHeader() {}, once() {}, end() {}, write(chunk) { data.push(chunk.trim().slice(6)) } }
  return handler({ method: 'GET', headers: { accept: 'text/event-stream' }, url }, res).then(() => data)
}
const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
const requests = []
const replies = []
const fetch = globalThis.fetch
const previousWS = globalThis.WebSocket
globalThis.fetch = async (url, init) => {
  requests.push({ url, body: JSON.parse(init.body), session: init.headers['session-id'], thread: init.headers['thread-id'] })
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
  replies.push(stream({ type: 'response.output_item.done', item: checkpoint }, completed([])))
  await engine.compactNow(manual, signal, 'command-1')
  assert.deepEqual(progress, ['false', 'true', 'false'])
  assert.deepEqual(other, ['false'])
  assert.deepEqual(requests[0].body.input.at(-1), { type: 'compaction_trigger' })
  assert.equal(requests[0].body.prompt_cache_key, 'thread')
  assert.equal(requests[0].body.max_output_tokens, config.maxTokens)
  assert.equal(requests[0].body.temperature, config.temperature)
  assert.deepEqual([requests[0].session, requests[0].thread], ['thread', 'thread'])
  const { session } = manual
  const messages = JSON.parse(JSON.stringify(session.surface.nodes.map(i => deriveEventMessage(session.eventAt(i)))))
  await enable(false)
  replies.push(stream(completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }])))
  const reply = ctx.waterfall('llm/stream', { ...config, messages, signal }, () => assert.fail('native replay'))
  const chunks = await Array.fromAsync(reply)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(requests[1].body.input.map(i => i.type === 'compaction' ? i : i.content[0].text), ['rules', 'task', checkpoint, 'tail'])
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
  assert.equal(requests.at(-1).body.instructions, 'rules')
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
  // Real /compact excludes the final answer even with retainTokens=0. The WS
  // continuation may use it as context, but the durable span must not grow.
  await enable(true, 'websocket')
  const frames = []
  globalThis.WebSocket = class extends EventTarget {
    readyState = 0
    constructor() { super(); queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')) }) }
    send(data) {
      frames.push(JSON.parse(data))
      const output = frames.length === 1 ? [{ type: 'message', role: 'assistant', phase: 'final_answer',
        content: [{ type: 'output_text', text: 'kept answer' }] }] : [checkpoint]
      const event = completed(output)
      event.response.id = 'reply-' + frames.length
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }))
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')) }
  }
  const idle = owner()
  const history = idle.session.deriveMessages().slice(0, -1)
  const chat = await Array.fromAsync(ctx.waterfall('llm/stream', { ...config, sessionId: 'thread', messages: history, signal },
    () => assert.fail('native chat')))
  const answer = text('assistant', 'kept answer')
  answer.source = { kind: 'model', provider: config.provider, model: config.model, replayState: chat.at(-1).replayState }
  Object.assign(idle.session.eventAt(3), { type: 'assistant/message', data: { message: answer } })
  await engine.compactNow(idle, signal, 'manual-ws')
  assert.equal(frames.length, 2)
  assert.deepEqual(frames[1], { ...frames[0], input: [{ type: 'compaction_trigger' }], previous_response_id: 'reply-1' })
  assert.equal(idle.session.deriveMessages().at(-1), answer)
  assert.deepEqual(idle.session.deriveMessages()[1].content.find(b => b.codexWs).codexWs.output, [frames[0].input[1], checkpoint])
} finally {
  globalThis.fetch = fetch
  globalThis.WebSocket = previousWS
  await plugin.dispose()
}
assert.equal(engine.summarize, original)
assert.equal(pruner.pruneSession, originalPrune)
await second.close()
await unregister()
await empty()
console.log('DSH isolated presets, lifecycle, manual, replay, pressure, overflow and native routing passed')
