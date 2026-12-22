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

const provider = 'custom', model = 'company/demo', sessionId = 'session'
const route = { provider, model, baseURL: 'https://test.invalid/v1', source: 'dsh', persistent: true, verbosity: '' }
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
  await save({ enabled: true })
  assert.equal(state.persistent(routes[0], sessionId, model), false)
})

test('Persistent substitutes the public deadline for effort and appends only the hosted clock', () => {
  for (const transport of ['websocket', 'sse']) {
    const body = create([task], true, {}, transport)
    assert.deepEqual(body.reasoning, { experimental: { persistent: { deadline: '24h' } } })
    assert.deepEqual(body.tools.map(tool => tool.type), ['function', 'clock'])
    assert.deepEqual(body.include, ['reasoning.encrypted_content'])
    assert.equal(body.store, false)
    assert.deepEqual(create([task], true, { tools: [] }, transport).tools, [{ type: 'clock' }])
    for (const ordinary of [create([task], false), create([task], true, { purpose: 'session-title' })]) {
      assert.deepEqual(ordinary.reasoning, { effort: 'mapped', summary: 'auto' })
      assert.deepEqual(ordinary.tools.map(tool => tool.type), ['function'])
    }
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
  const done = output.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item }))
  for (const events of [[completed(output)], [...done, completed(output)], [...done, completed([])]]) {
    const assembler = assemble(events)
    assert.equal(assembler.finish.kind, 'tool-calls')
    assert.deepEqual(assembler.blocks().map(b => b.type), ['reasoning', 'tool-call'])
    const answer = assembler.message({ provider, model, replayState: structuredClone(assembler.replayState) })
    const next = [task, answer, result]
    const state = commitContinuation(create([task]), completed(output).response, sessionId)
    const body = create(next)
    assert.deepEqual(body.input.slice(1, -1), output)
    assert.deepEqual(create(next, true, {}, 'sse').input, body.input)
    const suffix = continuationBody(body, state, sessionId)
    assert.equal(suffix.previous_response_id, 'response')
    assert.deepEqual(suffix.input, [{ type: 'function_call_output', call_id: 'c', output: '3' }])
    assert.deepEqual(create(next, false).input.slice(1, -1), [reasoning, call])
    assert.equal(continuationBody(create(next, false), state, sessionId).previous_response_id, undefined)
    assert.deepEqual(create(next, true, { provider: 'other' }).input.slice(1, -1), [call])
  }
})

test('a checkpoint keeps the clock cutoff while disabled mode filters it out', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
  const input = assemble([completed([deadline, call])])
  const answer = input.message({ provider, model, replayState: input.replayState })
  globalThis.fetch = async (_, init) => {
    const request = JSON.parse(init.body)
    assert.equal(request.reasoning.experimental.persistent.deadline, '24h')
    assert.equal(request.tools.at(-1).type, 'clock')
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
