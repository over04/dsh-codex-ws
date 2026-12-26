import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { afterEach, test } from 'node:test'
import { resolveSettings } from '../src/host/config.ts'
import { bindClients } from '../src/host/lifecycle.ts'
import { createTransportStatus } from '../src/host/status.ts'
import { RetryBudget, httpFailure, requestRetryDelay, TransportError } from '../src/features/recovery.ts'
import { mountSocketPool, runTransport } from '../src/features/transport.ts'
import { buildCreateBody, promptCacheKey } from '../src/features/responses.ts'
const thread = promptCacheKey('thread', undefined, 'test')

const cfg = resolveSettings({ baseURL: 'https://test.invalid/v1', apiKey: 'offline' })
const request = { provider: 'test', sessionId: 'thread', requestId: 'ignored', body: { model: 'test', input: [] } }
const next = () => new Promise(setImmediate)
const failed = code => new TypeError('fetch failed', { cause: Object.assign(Error('offline'), { code }) })

test('only a new idle agent schedules startup; reattachment and immediate disposal do not', async () => {
  const { pool, dispose } = mountSocketPool()
  const ctx = new EventEmitter()
  const lifetime = new AbortController()
  const calls = []
  bindClients(ctx, pool, lifetime.signal, () => {}, async (agent, signal) => { calls.push({ agent, signal }) })
  const agent = { session: { id: 'new' } }
  const closed = { session: { id: 'closed' } }
  ctx.emit('agent/created', { agent, source: 'startup' })
  ctx.emit('agent/created', { agent: { session: { id: 'saved' } }, source: 'resume' })
  ctx.emit('agent/created', { agent: closed, source: 'startup' })
  ctx.emit('agent/disposed', { agent: closed })
  assert.equal(calls.length, 0)
  await next()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].agent, agent)
  ctx.emit('session/event', agent.session, { type: 'model/selection' })
  await next()
  assert.equal(calls.length, 2, 'idle model switch before first request re-triggers startup prewarm')
  ctx.emit('session/event', agent.session, { type: 'request/header' })
  ctx.emit('session/event', agent.session, { type: 'model/selection' })
  await next()
  assert.equal(calls.length, 2, 'no startup prewarm after first request header')
  ctx.emit('agent/disposed', { agent })
  assert.equal(calls[0].signal.aborted, true)
  lifetime.abort()
  dispose()
})
const success = () => new Response('data: {"type":"response.completed","response":{"id":"done","output":[]}}\n\n')
const original = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket }
afterEach(() => Object.assign(globalThis, original))

test('request, network and stream retry counters do not consume each other', () => {
  assert.equal(cfg.requestMaxRetries, 4)
  assert.equal(cfg.unboundedConnectionRetries, true)
  const connection = httpFailure('ENOTFOUND', false, false)
  const ordinary = httpFailure('ENOTFOUND', true, false)
  const budget = new RetryBudget(1, 'sse')
  assert.equal(requestRetryDelay(connection, 4, 4), undefined)
  assert.equal(requestRetryDelay(ordinary, 0, 4), undefined)
  for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
    assert.equal(budget.decide(connection, false, true), delay)
  }
  assert.ok(budget.decide(ordinary, false, true) <= 220)
  assert.throws(() => budget.decide(ordinary, false, true), e => e.exhausted)
  for (const code of ['EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']) {
    assert.equal(httpFailure(code, false, false).phase, 'connect')
  }
  const server = new TransportError('busy', { phase: 'request' })
  server.headers = { 'retry-after-ms': 4321 }
  server.status = 503
  assert.equal(requestRetryDelay(server, 0, 4), 4321)
  server.workStarted = true
  assert.equal(requestRetryDelay(server, 0, 4), undefined)
})

test('after WS fallback, ten minutes of DNS failures resume on HTTP without restarting WS', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { pool, dispose } = mountSocketPool()
  t.after(dispose)
  const notices = [], attempts = []
  let upgrades = 0, online = false
  globalThis.WebSocket = class { constructor() { upgrades++; throw failed('ENOTFOUND') } }
  globalThis.fetch = async (_, init) => { attempts.push(init); if (!online) throw failed('ENOTFOUND'); return success() }
  const config = { ...cfg, socketPool: pool, requestMaxRetries: 0, streamMaxRetries: 0 }
  const run = () => Array.fromAsync(runTransport(config, 'auto', { ...request, turnKey: 'one', onRecovery: n => notices.push(n?.kind) }))
  const pending = run()
  await next()
  assert.deepEqual(notices, ['fallback', 'network'])
  for (const delay of [5000, 10000, 20000, 40000, ...Array(9).fill(60000)]) {
    const count = attempts.length
    t.mock.timers.tick(delay - 1); await next()
    assert.equal(attempts.length, count)
    t.mock.timers.tick(1); await next()
    assert.equal(attempts.length, count + 1)
  }
  online = true
  t.mock.timers.tick(60000)
  assert.equal((await pending).at(-1).response.id, 'done')
  assert.equal(notices.at(-1), undefined)
  await run()
  assert.equal(upgrades, 1)
  assert.equal(new Set(attempts.map(r => r.headers['x-codex-turn-metadata'])).size, 1)
  assert.notEqual(thread, 'thread')
  assert.ok(attempts.every(r => r.headers['x-client-request-id'] === thread && !JSON.parse(r.body).previous_response_id))
})

test('cancellation interrupts either HTTP backoff without sending another POST', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const requestMaxRetries of [0, 4]) {
    const abort = new AbortController()
    let posts = 0
    globalThis.fetch = async () => { posts++; throw failed('ENOTFOUND') }
    const waiting = Array.fromAsync(runTransport({ ...cfg, requestMaxRetries }, 'sse', { ...request, signal: abort.signal }))
    await next()
    abort.abort()
    await assert.rejects(waiting, e => e.code === 'ABORTED')
    t.mock.timers.tick(600000); await next()
    assert.equal(posts, 1)
  }
})

test('auxiliary work and opted-out connections exhaust; billed errors never replay', async () => {
  const config = { ...cfg, requestMaxRetries: 0, streamMaxRetries: 0 }
  globalThis.fetch = async () => { throw failed('ENOTFOUND') }
  for (const args of [{ purpose: 'title' }, { bounded: true }, { sessionId: undefined }]) {
    await assert.rejects(Array.fromAsync(runTransport(config, 'sse', { ...request, ...args })), e => e.exhausted)
  }
  await assert.rejects(Array.fromAsync(runTransport({ ...config, unboundedConnectionRetries: false }, 'sse', request)), e => e.exhausted)
  let posts = 0
  globalThis.fetch = async () => { posts++; return Response.json({ usage: { input_tokens: 3 } }, { status: 503 }) }
  await assert.rejects(Array.fromAsync(runTransport(cfg, 'sse', request)), e => e.workStarted && e.usage.input_tokens === 3)
  assert.equal(posts, 1)
})

test('TTL is optional, independent of session identity, and excluded from auxiliary calls', () => {
  const make = (cacheTtl, profile, purpose) => buildCreateBody({ ...cfg, cacheTtl },
    { provider: 'test', sessionId: 'thread', model: 'model', messages: [], purpose }, { transport: 'auto', profile })
  for (const ttl of ['30m', '12h']) {
    const { body, requestId } = make(ttl)
    assert.equal(requestId, thread)
    assert.equal(body.prompt_cache_key, requestId)
    assert.deepEqual(body.prompt_cache_options, { ttl })
    const omitted = make(ttl, { cacheRetention: 'none' })
    assert.equal(omitted.requestId, requestId)
    assert.equal(omitted.body.prompt_cache_key, undefined)
    assert.equal(omitted.body.prompt_cache_options, undefined)
    assert.equal(make(ttl, {}, 'session-title').body.prompt_cache_options, undefined)
  }
  assert.equal(make('default').body.prompt_cache_options, undefined)
  assert.equal(make().body.prompt_cache_options, undefined)
})

test('an open thread retains HTTP across turns, not across client disposal and resume', async t => {
  const { pool, dispose } = mountSocketPool({})
  t.after(dispose)
  const ctx = new EventEmitter()
  const id = request.sessionId
  let agent = { session: { id } }, seq = 19
  const agents = { list: () => [agent], get: () => agent, turnBoundaryOf: () => ({ openTurnStartSeq: seq }) }
  ctx.get = () => agents
  const resets = []
  const forClient = bindClients(ctx, pool, new AbortController().signal, key => resets.push(key))
  let upgrades = 0
  const seen = []
  globalThis.WebSocket = class { constructor() { upgrades++; throw failed('ENOTFOUND') } }
  globalThis.fetch = async (_, init) => {
    seen.push(init.headers)
    const answer = success()
    answer.headers.set('x-codex-turn-state', 'route')
    return answer
  }
  const config = { ...cfg, streamMaxRetries: 0, socketPool: pool }
  const run = () => Array.fromAsync(runTransport(config, 'auto', { ...request, ...forClient(id) }))
  const first = forClient(id)
  await run(); await run()
  seq++ // tool-jobs woke the agent; there is no new human message.
  await run()
  assert.equal(upgrades, 1)
  assert.deepEqual(seen.map(h => h['x-codex-turn-state']), [undefined, 'route', undefined])
  const turns = seen.map(h => JSON.parse(h['x-codex-turn-metadata']).turn_id)
  assert.equal(turns[0], turns[1])
  assert.notEqual(turns[1], turns[2])
  const old = agent
  ctx.emit('agent/disposed', { agent })
  assert.equal(first.signal.aborted, true)
  assert.equal(pool.sessions.size, 0)
  assert.equal(pool.owners.size, 0)
  assert.deepEqual(resets, [id])
  agent = { session: { id } }
  ctx.emit('agent/created', { agent })
  ctx.emit('agent/disposed', { agent: old })
  await run()
  assert.equal(upgrades, 2)
  assert.equal(seen.at(-1)['session-id'], seen[0]['session-id'])
  assert.equal(seen.at(-1)['x-codex-turn-state'], undefined)
})

test('SSE replays the initial routing header through V2, then isolates the next turn', async t => {
  const { pool, dispose } = mountSocketPool()
  t.after(dispose)
  const headers = []
  globalThis.fetch = async (_, init) => {
    headers.push(init.headers)
    const response = success()
    response.headers.set('x-codex-turn-state', 'sample-' + headers.length)
    return response
  }
  const run = (turnKey, input) => Array.fromAsync(runTransport({ ...cfg, socketPool: pool }, 'sse', {
    ...request, turnKey, body: { ...request.body, prompt_cache_key: request.sessionId, input },
  }))
  const window = [{ type: 'compaction', encrypted_content: 'checkpoint' }]
  await run('first', [])
  await run('first', [{ type: 'compaction_trigger' }])
  await run('first', window)
  await run('second', window)
  const meta = headers.map(h => JSON.parse(h['x-codex-turn-metadata']))
  assert.deepEqual(meta.map(m => m.window_number), [0, 0, 1, 1])
  assert.equal(new Set(meta.slice(0, 3).map(m => m.turn_id)).size, 1)
  assert.notEqual(meta[2].turn_id, meta[3].turn_id)
  assert.deepEqual(headers.map(h => h['x-codex-turn-state']), [undefined, 'sample-1', 'sample-1', undefined])
})

test('recovery feedback is scoped, replayed on reconnect, and cleared on release or abort', async () => {
  const status = createTransportStatus()
  const selection = { sessionId: 'thread', model: 'model', provider: 'test' }
  const watch = () => {
    const res = Object.assign(new EventEmitter(), { data: [], setHeader() {}, write(text) { this.data.push(text) }, end() {} })
    status.watch({ url: '/state?' + new URLSearchParams({ ...selection, recovery: '1' }) }, res,
      [{ enabled: true, provider: 'test', transport: 'sse' }])
    return res.data
  }
  const viewer = watch()
  const observer = status.observe(selection)
  const control = new AbortController()
  globalThis.fetch = async () => Response.json({}, { status: 503, headers: { 'retry-after': '60' } })
  const stream = Array.fromAsync(runTransport(cfg, 'sse', { ...request, signal: control.signal, onRecovery: observer.recovery }))
  await next()
  assert.match(viewer.at(-1), /"kind":"retry","attempt":1,"limit":4/)
  const reopened = watch()
  assert.equal(reopened.at(-1), viewer.at(-1))
  control.abort()
  await assert.rejects(stream, /aborted/)
  assert.match(reopened.at(-1), /data: null/)
  observer.recovery({ kind: 'network' })
  assert.match(watch().at(-1), /network/)
  status.resetSession(selection.sessionId)
  observer.recovery({ kind: 'network' })
  assert.equal(watch().length, 1)
  status.dispose()
})
