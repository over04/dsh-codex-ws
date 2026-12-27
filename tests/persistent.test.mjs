import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { registerStateRoute } from '../src/host/state.ts'
import { buildCreateBody, ResponseStreamMapper } from '../src/features/responses.ts'
import { commitContinuation, continuationBody } from '../src/features/continuation.ts'
import { remoteSummary } from '../src/features/compact.ts'
import { interceptedStream } from '../src/features/stream.ts'
import { createRuntime } from '../src/host/runtime.ts'

const provider = 'custom', model = 'company/demo', sessionId = 'session'
const route = { provider, model, baseURL: 'https://test.invalid/v1', source: 'dsh', persistent: true, responsesLite: true, verbosity: '' }
const profile = { models: [{ id: model, reasoningEfforts: { high: 'mapped' } }, { id: 'gpt-6.3-astra' }] }
const scope = { provider, model, sessionId }
const task = { role: 'user', content: [{ type: 'text', text: 'task' }] }
const deadline = { type: 'reasoning_deadline', id: 'rd_1', deadline: '2026-12-08T14:00:00Z', reason: 'activated' }
const reminder = { type: 'current_time_reminder', id: 'ctr_1', current_time: '2026-12-07T14:00:00Z' }
const clock = [{ type: 'clock_call', id: 'cc_1', call_id: 'time' },
  { type: 'clock_call_output', id: 'cco_1', call_id: 'time', output: '2026-12-07T14:20:00Z' }]
const reasoning = { type: 'reasoning', summary: [], encrypted_content: 'opaque' }
const call = { type: 'function_call', call_id: 'c', name: 'add', arguments: '{}' }
const result = { role: 'tool', toolCallId: 'c', content: [{ type: 'text', text: '3' }] }
const completed = output => ({ type: 'response.completed', response: { id: 'response', output } })
const doneEvents = output => output.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item }))
const create = (messages, persistent = true, overrides = {}, transport = 'websocket') => buildCreateBody(
  { ...route, persistent }, { ...scope, messages, reasoningEffort: 'high', tools: [{ name: 'add' }], ...overrides },
  { transport, profile }).body

test('model permissions require opt-in, survive reload, and do not grant session activation', async t => {
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-persistent-'))
  t.after(() => { if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome })
  const routes = [provider, 'other'].map(provider => ({ provider, profile }))
  let handler
  const mount = () => registerStateRoute({
    effect: setup => t.after(setup()),
    webServer: { register: route => { handler = route.handler; return () => {} } },
  }, {}, () => routes)
  let state = mount()
  async function save(data, expected = 200) {
    const response = { setHeader() {}, end(value) { this.body = JSON.parse(value) } }
    await handler({ method: 'POST', on(name, callback) {
      if (name === 'data') callback(Buffer.from(JSON.stringify({ provider, ...data })))
      if (name === 'end') callback()
    } }, response)
    assert.equal(response.statusCode, expected, JSON.stringify(response.body))
    return response.body
  }
  const allow = { model, allowPersistent: true }, activate = { ...scope, persistent: true }
  await save(allow, 409)
  await save({ enabled: true, transport: 'sse' })
  assert.equal(state.preferences(provider).persistentModels, undefined)
  await save(activate, 409)
  await save({ ...allow, model: 'not-saved' }, 409)
  await save({ ...allow, model: ' ' }, 400)
  await save({ ...allow, enabled: true }, 400)
  await save({ ...activate, allowPersistent: true }, 400)
  await save({ persistentModels: [model] }, 400)
  await save(allow)
  await save(allow)
  assert.deepEqual(state.preferences(provider).persistentModels, [model])
  state = mount()
  assert.deepEqual(state.preferences(provider).persistentModels, [model])
  assert.equal(state.persistent(routes[0], sessionId, model), false)
  const res = Object.assign(new EventEmitter(), { setHeader() {}, events: [], write(data) { this.events.push(data) }, end() {} })
  await handler({ method: 'GET', headers: { accept: 'text/event-stream' },
    url: '/codex-ws/state?' + new URLSearchParams({ ...scope, persistent: '1' }) }, res)
  assert.match(res.events.at(-1), /event: persistent\ndata: false/)
  await save(activate)
  assert.match(res.events.at(-1), /event: persistent\ndata: true/)
  assert.equal(state.persistent(routes[0], sessionId, model), true)
  assert.equal(state.persistent(routes[0], sessionId, 'gpt-6.3-astra'), false)
  assert.equal(state.persistent(routes[0], 'another', model), false)
  await save({ provider: 'other', enabled: true })
  await save({ provider: 'other', ...allow })
  assert.equal(state.persistent(routes[1], sessionId, model), false)
  await save({ model, allowPersistent: false })
  assert.match(res.events.at(-1), /event: persistent\ndata: false/)
  await save(allow)
  assert.equal(state.persistent(routes[0], sessionId, model), false)
  await save(activate)
  await save({ enabled: false })
  await save({ postTurnCompactPercent: 65 }, 409)
  await save({ postTurnCompactPercent: '65' }, 400)
  await save({ postTurnCompactPercent: -1 }, 400)
  await save({ postTurnCompactPercent: 101 }, 400)
  await save({ postTurnCompactPercent: 65.5 }, 400)
  await save({ asyncCompactPercent: 70 }, 409)
  await save({ asyncCompactPercent: 0 }, 400)
  await save({ asyncCompactPercent: 101 }, 400)
  await save({ asyncCompactPercent: '70' }, 400)
  await save({ enabled: true, remoteCompact: false })
  await save({ postTurnCompactPercent: 65 }, 409)
  await save({ asyncCompactPercent: 70 }, 409)
  await save({ remoteCompact: true, postTurnCompactPercent: 72 })
  await save({ asyncCompactPercent: 70 }, 409)
  await save({ asyncCompact: true, asyncCompactPercent: 75 })
  await save({ asyncCompact: false })
  assert.equal(state.preferences(provider).asyncCompact, undefined)
  assert.equal(state.preferences(provider).asyncCompactPercent, undefined, 'turning asyncCompact off clears stale threshold')
  await save({ asyncCompact: true, asyncCompactPercent: 75 })
  state = mount()
  assert.equal(state.preferences(provider).postTurnCompactPercent, 72)
  assert.equal(state.preferences(provider).asyncCompactPercent, 75)
  assert.equal(state.preferences('other').postTurnCompactPercent, undefined)
  assert.equal(state.preferences('other').asyncCompactPercent, undefined)
  await save({ postTurnCompactPercent: 100, asyncCompactPercent: 1 })
  assert.equal(state.preferences(provider).postTurnCompactPercent, 100)
  assert.equal(state.preferences(provider).asyncCompactPercent, 1)
  await save({
    transport: 'auto', fast: 'disabled', remoteCompact: true, responsesLite: true, cacheTtl: 'default',
    steering: false, postTurnCompactPercent: 0, asyncCompact: false, asyncCompactPercent: 65,
  })
  assert.equal(state.preferences(provider).postTurnCompactPercent, undefined)
  assert.equal(state.preferences(provider).asyncCompact, undefined)
  assert.equal(state.preferences(provider).asyncCompactPercent, undefined)
  assert.equal(state.persistent(routes[0], sessionId, model), false)
})

test('Persistent substitutes the public deadline for effort and appends only the hosted clock', () => {
  for (const transport of ['websocket', 'sse']) {
    const body = create([task], true, {}, transport)
    assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: '24h' } } })
    assert.equal(body.tools, undefined)
    assert.deepEqual(body.input[0].tools.map(tool => tool.type), ['namespace', 'clock'])
    assert.deepEqual(body.include, ['reasoning.encrypted_content'])
    assert.equal(body.store, false)
    assert.deepEqual(create([task], true, { tools: [] }, transport).input[0].tools, [{ type: 'clock' }])
    for (const ordinary of [create([task], false), create([task], true, { purpose: 'session-title' })]) {
      assert.deepEqual(ordinary.reasoning, { effort: 'mapped', summary: 'auto', context: 'all_turns' })
      assert.deepEqual(ordinary.input[0].tools.map(tool => tool.type), ['namespace'])
    }
    const standard = buildCreateBody({ ...route, persistent: true, responsesLite: false },
      { ...scope, messages: [task], reasoningEffort: 'high', tools: [{ name: 'add' }] }, { transport, profile }).body
    assert.deepEqual(standard.tools.map(tool => tool.type), ['function', 'clock'])
    assert.deepEqual(standard.include, ['reasoning.encrypted_content'])
  }
})

function assemble(events) {
  const mapper = new ResponseStreamMapper(route)
  const assembler = new BlockAssembler()
  for (const event of events) for (const chunk of mapper.handleEvent(event)) assembler.push(chunk)
  return assembler
}

test('clock events never invoke local tools and survive WS suffix validation, reconnect and SSE', () => {
  const output = [deadline, reminder, reasoning, ...clock, call]
  const done = doneEvents(output)
  for (const events of [[...done, completed(output)], [...done, completed([])]]) {
    const assembler = assemble(events)
    assert.equal(assembler.finish.kind, 'tool-calls')
    assert.deepEqual(assembler.blocks().map(b => b.type), ['reasoning', 'tool-call'])
    const answer = assembler.message({ provider, model, replayState: structuredClone(assembler.replayState) })
    const next = [task, answer, result]
    const state = commitContinuation(create([task]), completed(output).response, sessionId)
    const body = create(next)
    assert.deepEqual(body.input.slice(2, -1), output)
    assert.deepEqual(create(next, true, {}, 'sse').input, body.input)
    const suffix = continuationBody(body, state, sessionId)
    assert.equal(suffix.previous_response_id, 'response')
    assert.deepEqual(suffix.input, [{ type: 'function_call_output', call_id: 'c', output: '3' }])
    assert.deepEqual(create(next, false).input.slice(2, -1), [reasoning, call])
    assert.equal(continuationBody(create(next, false), state, sessionId).previous_response_id, undefined)
    assert.deepEqual(create(next, true, { provider: 'other' }).input.slice(2, -1), [call])
  }
})

test('a checkpoint keeps the clock cutoff while disabled mode filters it out', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
  const input = assemble([...doneEvents([deadline, call]), completed([deadline, call])])
  const answer = input.message({ provider, model, replayState: input.replayState })
  globalThis.fetch = async (_, init) => {
    const request = JSON.parse(init.body)
    assert.equal(request.reasoning.experimental.persistent.deadline, '24h')
    assert.equal(request.input[0].tools.at(-1).type, 'clock')
    assert.deepEqual(request.input.find(item => item.type === 'reasoning_deadline'), deadline)
    return new Response('data: ' + JSON.stringify(completed([checkpoint])) + '\n\n')
  }
  const { summary } = await remoteSummary({ ...route, transport: 'sse', sseUrl: route.baseURL + '/responses', apiKey: 'fixture', streamIdleTimeoutMs: 2000 },
    { ...scope, messages: [task, answer, result] }, { profile, imageLimits: () => ({}) })
  const messages = [{ role: 'user', source: { kind: 'compact-checkpoint' }, content: summary }]
  assert.deepEqual(create(messages).input.slice(-2), [checkpoint, deadline])
  assert.deepEqual(create(messages, false).input.at(-1), checkpoint)
})

test('deadline expiry is terminal and never retries or dispatches an unfinished tool', () => {
  const chunks = new ResponseStreamMapper(route).handleEvent({ type: 'response.incomplete', response: {
    incomplete_details: { reason: 'reasoning_deadline_exceeded' }, output: [call],
  } })
  assert.equal(chunks.at(-1).reason.failure.code, 'REASONING_DEADLINE_EXCEEDED')
  assert.ok(!chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call'))
})

test('clock HTTP rejection negotiates once per provider, model and endpoint, without dropping the turn deadline', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const requests = []
  const cfg = { baseURL: route.baseURL, apiKey: 'fixture' }
  const { runtime } = createRuntime({}, cfg)
  const resolve = (id = provider, name = model) => runtime({ provider: id }, { transport: 'sse', fast: 'disabled', responsesLite: true }, true, name)
  const projection = { profile, imageLimits: () => ({}) }
  const send = async (messages, turn = 'one') => {
    const assembler = new BlockAssembler()
    for await (const chunk of interceptedStream({ ...scope, messages }, resolve, projection, undefined, undefined, turn)) assembler.push(chunk)
    return assembler
  }
  const hasClock = body => body.tools?.some(t => t.type === 'clock') ||
    body.input.some(item => item.type === 'additional_tools' && item.tools.some(t => t.type === 'clock'))
  const checkpoint = { type: 'compaction', encrypted_content: 'cipher' }
  globalThis.fetch = async (_, init) => {
    const payload = JSON.parse(init.body)
    requests.push(payload)
    if (hasClock(payload)) return Response.json({ error: { message: 'Unsupported tool type: clock' } }, { status: 400 })
    const output = payload.input.at(-1).type === 'compaction_trigger' ? [checkpoint] : [call]
    return new Response([...doneEvents(output), completed(output)].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
  }
  const first = await send([task])
  assert.equal(first.finish.kind, 'tool-calls')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].tool_choice, undefined)
  assert.equal(requests[1].tools, undefined)
  assert.equal(requests[1].input.some(i => i.type === 'additional_tools'), false)
  const clock = first.replayState.response.codexWsClock
  assert.equal(clock.deadline - clock.now, 86_400_000)
  assert.equal((await resolve('other')).settings.localClock, false)
  assert.equal((await resolve(provider, 'other')).settings.localClock, false)
  const history = [task, first.message({ provider, model, replayState: first.replayState }), result]
  const next = await send(history)
  assert.equal(requests.length, 3)
  assert.deepEqual(requests[2].input[1], requests[1].input[1])
  assert.equal(next.replayState.response.codexWsClock.deadline, clock.deadline)
  const { summary } = await remoteSummary((await resolve()).settings, { ...scope, messages: history }, projection, undefined, 'one')
  assert.equal(requests.at(-1).reasoning.effort, 'disabled')
  const restored = await send([{ role: 'user', source: { kind: 'compact-checkpoint' }, content: summary }])
  assert.equal(restored.replayState.response.codexWsClock.deadline, clock.deadline)
  cfg.baseURL = 'https://elsewhere.invalid/v1'
  assert.equal((await resolve()).settings.localClock, false)
})

test('a rejected hosted clock is negotiated for V2 or standalone without replaying a rejected trigger', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const settings = { ...route, transport: 'sse', sseUrl: route.baseURL + '/responses', apiKey: 'fixture', streamIdleTimeoutMs: 3000 }
  const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
  const hasClock = body => body.tools?.some(t => t.type === 'clock') ||
    body.input.some(item => item.type === 'additional_tools' && item.tools.some(t => t.type === 'clock'))
  for (const standalone of [true, false]) {
    const requests = []
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push({ url, body })
      if (standalone && !url.endsWith('/compact')) return Response.json({ error: { message: 'unsupported compaction_trigger' } }, { status: 400 })
      if (hasClock(body)) return Response.json({ error: { message: 'Unsupported tool type: clock' } }, { status: 422 })
      return standalone ? Response.json({ output: [checkpoint] }) : new Response('data: ' + JSON.stringify(completed([checkpoint])) + '\n\n')
    }
    const { summary } = await remoteSummary(settings, { ...scope, messages: [task], tools: [{ name: 'add' }] }, { profile })
    assert.equal(summary[0].codexWs.output.at(-1).encrypted_content, 'opaque')
    assert.equal(requests.length, standalone ? 3 : 2)
    assert.equal(requests.at(-1).url.endsWith('/compact'), standalone)
    if (standalone) assert.deepEqual(requests.at(-1).body.tools.map(t => t.type), ['function'])
    else {
      assert.deepEqual(requests.at(-1).body.input[0].tools.map(t => t.type), ['namespace'])
      assert.equal(requests.at(-1).body.tool_choice, 'auto')
    }
    assert.equal(requests.at(-1).body.reasoning.effort, 'disabled')
  }
})

test('unrelated, ambiguous and metered failures never negotiate a clock retry', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const rejection = { error: { message: 'Unsupported tool type: clock' } }
  const settings = { ...route, transport: 'sse', sseUrl: route.baseURL + '/responses', apiKey: 'test', streamIdleTimeoutMs: 3000, streamMaxRetries: 1 }
  for (const [status, data] of [[400, { ...rejection, usage: { input_tokens: 1 } }], [403, rejection],
    [400, { error: { message: 'Unsupported tool type: video_read' } }], [400, { ...rejection, output: [call] }]]) {
    let calls = 0
    globalThis.fetch = async (_, init) => {
      assert.ok(JSON.parse(init.body).input.some(item => item.tools?.some(tool => tool.type === 'clock')))
      calls++
      return Response.json(data, { status, headers: { 'retry-after': '0' } })
    }
    const chunks = await Array.fromAsync(interceptedStream({ ...scope, messages: [task] }, async () => ({ settings, transport: 'sse' }), {}))
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(calls, status === 403 ? 2 : 1, 'unclassified 403 consumes a stream retry without changing tools')
  }
})
