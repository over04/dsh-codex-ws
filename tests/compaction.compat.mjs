// Run with compat exec: real Cordis + DSH compaction transactions, no live model.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply, inject } from '../lib/index.js'

assert.ok(process.env.DSH_CLI && process.env.DSH_HOME, 'Use dsh-plugin-tools compat exec')
const host = createRequire(process.env.DSH_CLI)
const load = name => import(pathToFileURL(host.resolve(name)))
const { Context } = await load('@deepseek-ai/cordis')
const { default: Basic } = await load('@deepseek-ai/dsh-compaction-basic')
const { deriveEventMessage } = await load('@deepseek-ai/dsh-session')
const ctx = new Context()
const config = { provider: 'relay', model: 'demo' }
const route = { api: 'openai-responses' }
let handler, native = 0, pruned = 0
ctx.provide('webServer', { register(entry) { handler = entry.handler; return () => {} } })
ctx.provide('settings', { describe: () => [{ ns: 'relay', value: route }] })
ctx.provide('connection', {})
ctx.provide('sessions', { flush() {} })
ctx.provide('sessionProjections', { register: async () => ({}) })
ctx.provide('toolResultPruner', { pruneSession() { pruned++ } })
ctx.provide('llm', {
  listProviders: () => [{ id: 'relay' }],
  listConfigurableProviders: () => [{ provider: 'relay', settingsNs: 'relay', settingsPath: [] }],
  resolveModelInfo: async () => ({ context: { contextWindow: 128000 } }),
})
ctx.provide('tokenMeter', {
  estimateMessage: () => 100,
  measure: session => ({
    totalTokens: session.surface.replaceGeneration ? 200 : 120000,
    nodes: session.surface.nodes.map(seq => ({ seq, tokens: 30000, heuristicTokens: 30000 })),
  }),
})
const engine = new Basic(ctx, { auto: false, retainTokens: 1 })
const original = engine.summarize = async () => { native++ }
const plugin = ctx.plugin({ inject, apply: scope => apply(scope, {
  apiKey: 'offline-only', baseURL: 'https://test.invalid/v1/responses',
}) })
await plugin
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
async function enable(remoteCompact) {
  const data = JSON.stringify({ provider: 'relay', transport: 'sse', remoteCompact })
  const res = { setHeader() {}, end(value) { this.body = JSON.parse(value) } }
  await handler({ method: 'POST', on(name, fn) {
    if (name === 'data') fn(Buffer.from(data))
    if (name === 'end') fn()
  } }, res)
  assert.equal(res.statusCode, 200, JSON.stringify(res.body))
  assert.equal(res.body.providers[0].remoteCompact, remoteCompact)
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
globalThis.fetch = async (url, init) => {
  requests.push({ url, body: JSON.parse(init.body) })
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
  const progress = await watchProgress('thread', 'command-1')
  const other = await watchProgress('other', 'command-1')
  replies.push(stream({ type: 'response.output_item.done', item: checkpoint }, completed([])))
  await ctx.compaction.compactNow(manual, signal, 'command-1')
  assert.deepEqual(progress, ['false', 'true', 'false'])
  assert.deepEqual(other, ['false'])
  assert.deepEqual(requests[0].body.input.at(-1), { type: 'compaction_trigger' })
  const { session } = manual
  const messages = JSON.parse(JSON.stringify(session.surface.nodes.map(i => deriveEventMessage(session.eventAt(i)))))
  await enable(false)
  replies.push(stream(completed([{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }])))
  const reply = ctx.waterfall('llm/stream', { ...config, messages, signal }, () => assert.fail('native replay'))
  const chunks = await Array.fromAsync(reply)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(requests[1].body.input.map(i => i.type === 'compaction' ? i : i.content[0].text), ['rules', 'task', checkpoint, 'tail'])
  await engine.summarize({}, manual)
  ctx.toolResultPruner.pruneSession(session)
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
} finally {
  globalThis.fetch = fetch
  await plugin.dispose()
}
assert.equal(engine.summarize, original)
console.log('DSH manual, replay, pressure, overflow failure, native routing and disposal passed')
