import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AssistantStreamAccumulator, BlockAssembler } from '@deepseek-ai/dsh-llm'
import { buildCreateBody, promptCacheKey, ResponseStreamMapper } from '../src/features/responses.ts'
import { checkpointBlock } from '../src/features/checkpoint.ts'
import { commitContinuation, continuationBody } from '../src/features/continuation.ts'
import { usageOf } from '../src/features/failure.ts'
import { shouldFollowUp } from '../src/features/mapper.ts'
import { followUpBoundary, steeringExchange } from '../src/features/steer.ts'

const route = { provider: 'demo', model: 'test', baseURL: 'https://demo.invalid/v1', source: 'dsh' }
const added = (output_index, item) => ({ type: 'response.output_item.added', output_index, item })
const done = (output_index, item) => ({ type: 'response.output_item.done', output_index, item })
const end = (output = [], extra = {}) => ({ type: 'response.completed', response: { id: 'resp_a', output, ...extra } })
const text = (value) => ({ type: 'output_text', text: value })
const refusal = (value) => ({ type: 'refusal', refusal: value })
const message = (id, ...content) => ({ type: 'message', id, role: 'assistant', content })
const call = (n, args = '{"n":1}') => ({ type: 'function_call', id: 'fc_' + n, call_id: 'c' + n, name: 'sum', arguments: args })
const user = (value) => ({ role: 'user', content: [{ type: 'text', text: value }] })
const request = (messages, overrides = {}) => buildCreateBody({ verbosity: '', ...route, ...overrides },
  { ...route, sessionId: 's', messages, ...overrides }, { transport: 'websocket' }).body
function assemble(...events) {
  return assembleWith(new ResponseStreamMapper(route, 'test-key'), events)
}
function assembleWith(mapper, events) {
  const assembler = new BlockAssembler()
  const accumulator = new AssistantStreamAccumulator()
  const batches = events.map(event => mapper.handleEvent(event))
  const chunks = batches.flat()
  assert.equal(mapper.completed, true)
  assert.deepEqual(mapper.handleEvent(end([message('late', text('late'))])), [])
  assert.deepEqual(mapper.handleEvent({ type: 'response.output_text.delta', delta: 'late' }), [])
  assert.equal(chunks.filter(c => c.type === 'finish').length, 1)
  assert.equal(chunks.at(-1).type, 'finish')
  for (const [time, chunk] of chunks.entries()) assembler.push(accumulator.push({ time, chunk }).chunk)
  const { finish, replayState, usage } = assembler
  return { batches, chunks, blocks: assembler.blocks(), finish, replayState, usage, assembler }
}

test('remote checkpoints show only retained user text and replay even without text', () => {
  const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
  const kept = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'task' }] }
  assert.equal(checkpointBlock(route, [kept, checkpoint]).text, 'task')
  const block = checkpointBlock(route, [checkpoint])
  assert.equal(block.text, '')
  const saved = { role: 'user', source: { kind: 'compact-checkpoint' }, content: [block] }
  assert.deepEqual(request([saved]).input, [checkpoint])
})

test('refusal, partial and terminal-only content assemble identically without duplicate blocks', () => {
  const m = message('m', text('hello'), refusal('declined'))
  const delta = (type, delta, content_index) => ({ type: 'response.' + type + '.delta', delta, item_id: 'm', content_index })
  const result = assemble(
    delta('output_text', 'he', 0),
    { type: 'response.output_text.done', item_id: 'm', text: 'hello' },
    { type: 'response.content_part.done', item_id: 'm', part: text('hello') },
    delta('output_text', 'late', 0),
    delta('refusal', 'dec', 1),
    { type: 'response.refusal.done', item_id: 'm', content_index: 1, refusal: 'declined' },
    done(0, m), end([m]),
  )
  assert.equal(result.finish.kind, 'stop')
  assert.deepEqual(result.blocks, [{ type: 'text', text: 'hello' }, { type: 'text', text: 'declined' }])
  assert.equal(result.chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), 'hellodeclined')
  assert.deepEqual(assemble(done(0, m), end()).blocks, result.blocks)
  assert.deepEqual(assemble(end([m])).blocks, result.blocks)
  assert.deepEqual(assemble({ type: 'response.done', response: { status: 'completed', output: [m] } }).blocks, result.blocks)
})

test('unnumbered deltas stream immediately on the active item and never reopen completed items', () => {
  for (const ids of [['a', 'b'], [undefined, undefined]]) {
    const [a, b] = ids
    const first = message(a, text('one')), second = message(b, text('two'))
    const delta = value => ({ type: 'response.output_text.delta', delta: value })
    const { batches, blocks, finish } = assemble(
      added(undefined, message(a)), delta('o'), delta('ne'), done(undefined, first), delta('late'),
      added(undefined, message(b)), delta('t'), delta('wo'), done(undefined, second), end([first, second]))
    assert.equal(finish.kind, 'stop')
    assert.deepEqual(batches.map(batch => batch.filter(c => c.type === 'text-delta').map(c => [c.index, c.text])),
      [[], [[0, 'o']], [[0, 'ne']], [], [], [], [[1, 't']], [[1, 'wo']], [], []])
    assert.deepEqual(blocks.map(block => block.text), ['one', 'two'])
  }
  const events = [added(0, message('a')), added(1, message('b')),
    { type: 'response.output_text.delta', delta: 'b' },
    { type: 'response.output_text.delta', item_id: 'a', delta: 'a' },
    done(1, message('b', text('b'))), done(0, message('a', text('a'))), end()]
  const interleaved = assemble(...events)
  assert.equal(interleaved.finish.kind, 'stop')
  assert.deepEqual(interleaved.blocks.map(b => b.text), ['b', 'a'])
})

test('summary and raw reasoning deltas remain independent and replay one encrypted item', () => {
  const summary = ['one', 'two'].map(text => ({ type: 'summary_text', text }))
  const step = { id: 'r', type: 'reasoning', summary, encrypted_content: 'opaque' }
  const result = assemble(added(undefined, { id: 'r', type: 'reasoning' }),
    { type: 'response.reasoning_summary_text.delta', summary_index: 0, delta: 'one' },
    { type: 'response.reasoning_text.delta', content_index: 0, delta: 'raw' },
    { type: 'response.reasoning_summary_text.done', item_id: 'r', summary_index: 0, text: 'one extra' },
    { type: 'response.reasoning_summary_part.added', summary_index: 1 },
    { type: 'response.reasoning_summary_text.delta', summary_index: 1, delta: 'two' },
    { type: 'response.reasoning_text.delta', content_index: 0, delta: ' text' },
    { type: 'response.reasoning_summary_part.done', summary_index: 1, part: { type: 'summary_text', text: 'ignored' } },
    done(undefined, step), end([step]))
  assert.equal(result.finish.kind, 'stop')
  assert.deepEqual(result.batches[3], [])
  assert.deepEqual(result.batches[7], [])
  assert.deepEqual(result.chunks.filter(c => c.type === 'reasoning-delta').map(c => [c.index, c.text]),
    [[0, 'one'], [1, 'raw'], [0, '\n\n'], [0, 'two'], [1, ' text']])
  assert.deepEqual(result.blocks, [{ type: 'reasoning', text: 'one\n\ntwo' }, { type: 'reasoning', text: 'raw text' }])
  assert.equal(result.replayState.blocks.filter(b => b.thinkingSignature).length, 1)
  const assistant = result.assembler.message({ provider: route.provider, model: route.model, replayState: result.replayState })
  assert.deepEqual(request([assistant]).input, [{ type: 'reasoning', summary, encrypted_content: 'opaque' }])
  assert.deepEqual(assemble(end([step])).blocks, [result.blocks[0]])
})

test('sequential_cutoff delivers each matching summary.done once and still streams raw reasoning', () => {
  const summary = (item_id, summary_index, text) => ({ type: 'response.reasoning_summary_text.done', item_id, summary_index, text })
  const item = { id: 'r', type: 'reasoning' }
  const result = assembleWith(new ResponseStreamMapper(route, undefined, true), [
    summary('r', 0, 'before'), added(0, item), summary('other', 0, 'foreign'), summary(undefined, 0, 'missing'),
    { type: 'response.reasoning_summary_text.delta', item_id: 'r', summary_index: 0, delta: 'early' },
    summary('r', 0, 'one'), summary('r', 0, 'duplicate'),
    { type: 'response.reasoning_text.delta', content_index: 0, delta: 'raw' },
    { type: 'response.reasoning_summary_part.added', summary_index: 1 }, summary('r', 1, 'two'),
    done(0, item), summary('r', 2, 'late'), end([item]),
  ])
  assert.equal(result.finish.kind, 'stop')
  assert.deepEqual(result.batches.map(batch => batch.filter(c => c.type === 'reasoning-delta').map(c => c.text).join('')),
    ['', '', '', '', '', 'one', '', 'raw', '', '\n\ntwo', '', '', ''])
  assert.deepEqual(result.blocks.map(block => block.text), ['one\n\ntwo', 'raw'])
})

test('follow-up requires a valid terminal without a completed tool or a steering handoff', () => {
  const more = end([], { end_turn: false })
  const interrupted = { type: 'response.incomplete', response: { id: 'r', status: 'incomplete', incomplete_details: { reason: 'interrupted' } } }
  assert.equal(shouldFollowUp(more), true)
  assert.equal(shouldFollowUp(interrupted), true)
  for (const event of [end(), end([], { end_turn: true }), end([], { end_turn: 0 }), end([], { id: '', end_turn: false }),
    end({}, { end_turn: false }), end([null], { end_turn: false }), end([call(1)], { end_turn: false }),
    end([], { error: {}, end_turn: false }), end([], { status: 'cancelled', end_turn: false }),
    { ...interrupted, error: {} }, { ...interrupted, response: { ...interrupted.response, status: 'failed' } },
    { type: 'response.incomplete', response: { id: 'r', incomplete_details: { reason: 'steered' } } },
    followUpBoundary(more)]) assert.equal(shouldFollowUp(event), false)
  const exchange = steeringExchange({ listen(offer) { offer({ id: 'm', text: 'change', commit() {} }); return () => {} } }, () => true)
  exchange.handle({ type: 'response.created', response: { id: 'resp_a' } })
  exchange.handle({ type: 'response.steer.accepted', steer: { previous_response_id: 'resp_a', id: 's' } })
  assert.deepEqual(exchange.handle(more), [])
  assert.equal(shouldFollowUp(exchange.queuedFallback()), false)
  for (const event of [end([], { end_turn: false }), interrupted]) {
    const mapper = new ResponseStreamMapper(route)
    mapper.handleEvent(done(0, call(1)))
    assert.equal(mapper.shouldFollowUp(event), false)
    const result = assembleWith(mapper, [event])
    assert.equal(result.finish.kind, 'tool-calls')
    assert.deepEqual(result.blocks.map(block => block.id), ['c1'])
  }
  const mapper = new ResponseStreamMapper(route)
  mapper.handleEvent(added(0, call(1, '{')))
  assert.equal(mapper.hasPendingTool, true)
  assert.equal(mapper.shouldFollowUp(interrupted), true)
  assert.equal(mapper.shouldFollowUp(end([], { end_turn: false })), false)
  const partial = { ...interrupted, response: { ...interrupted.response, output: [{ ...call(1, '{'), status: 'incomplete' }] } }
  assert.equal(mapper.shouldFollowUp(partial), true)
  assert.deepEqual(mapper.handleEvent(followUpBoundary(partial)), [])
  assert.equal(mapper.hasPendingTool, false)
  const result = assembleWith(mapper, [done(0, message('new', text('ok'))), end()])
  assert.deepEqual(result.blocks, [{ type: 'text', text: 'ok' }])
  assert.equal(result.finish.kind, 'stop')
})

test('empty and reasoning-only completions stop normally and preserve usage and replay state', () => {
  assert.deepEqual(assemble(end()).finish, { kind: 'stop' })
  const usage = { input_tokens: 21, output_tokens: 3 }
  const empty = assemble({ type: 'response.done', response: { status: 'completed', id: 'empty', usage } })
  assert.deepEqual(empty.chunks.map(c => c.type), ['usage', 'finish'])
  assert.equal(empty.finish.kind, 'stop')
  assert.equal(empty.usage.totalTokens, 24)
  assert.equal(empty.replayState.response.responseId, 'empty')
  assert.deepEqual(empty.blocks, [])
  const reasoning = { type: 'reasoning', id: 'r', summary: [], encrypted_content: 'opaque' }
  const result = assemble(done(0, reasoning), end([], { usage }))
  assert.equal(result.finish.kind, 'stop')
  assert.equal(result.usage.outputTokens, 3)
  assert.equal(JSON.parse(result.replayState.blocks[0].thinkingSignature).encrypted_content, 'opaque')
  assert.equal(assemble(end({})).finish.failure.code, 'MALFORMED_RESPONSE')
})

test('parallel functions retain independent indices, raw arguments and a single validated close', () => {
  const a = call(1, ''), b = call(2, '')
  const result = assemble(added(0, a), added(1, b),
    { type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"n":' },
    { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"n":1}' },
    { type: 'response.function_call_arguments.done', item_id: 'fc_2', arguments: '{"n": 2}' },
    done(1, call(2, '{"n": 2}')), done(0, call(1)), end([call(1), call(2, '{"n": 2}')]))
  assert.equal(result.finish.kind, 'tool-calls')
  assert.deepEqual(result.blocks.map(({ id, arguments: args }) => [id, args]), [['c1', '{"n":1}'], ['c2', '{"n": 2}']])
  assert.equal(result.chunks.filter(c => c.type === 'block-end').length, 2)
  assert.ok(!result.chunks.some(c => c.type === 'tool-call-delta'))
  assert.deepEqual(assemble(done(0, call(1)), done(0, call(1)), end()).blocks, result.blocks.slice(0, 1))
})

test('partial, invalid and failed tool streams never finish as actionable tool calls', () => {
  const incomplete = reason => ({ type: 'response.incomplete', response: { incomplete_details: { reason } } })
  const start = [added(0, call(1, '')), { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"n":' }]
  const truncated = assemble(...start, incomplete('max_output_tokens'))
  assert.equal(truncated.finish.kind, 'max-tokens')
  assert.deepEqual(truncated.blocks, [])
  assert.equal(assemble(done(0, call(1)), incomplete('max_output_tokens')).finish.kind, 'max-tokens')
  assert.equal(assemble(...start, incomplete('content_filter')).finish.failure.code, 'CONTENT_REFUSED')
  assert.equal(assemble(...start, incomplete('interrupted')).finish.kind, 'aborted')
  assert.equal(assemble(...start, { type: 'response.cancelled' }).finish.kind, 'aborted')
  assert.equal(assemble(...start, end([], { status: 'failed', error: { code: 'invalid_request_error' } })).finish.kind, 'error')
  for (const events of [
    [...start, end()], [end([call(1, '')])], [end([call(1, 'null')])], [end([call(1, '[]')])],
    [end([call(1, '{"incomplete"')])], [end([{ ...call(1), call_id: '' }])],
    [end([call(1), { ...call(2), call_id: 'c1' }])], [end([{ ...call(1), status: 'incomplete' }])],
    [added(0, call(1)), done(0, call(2)), end()], [done(0, call(1)), end([call(1, '{}')])],
    [done(0, call(1)), done(1, { ...call(2), call_id: 'c1' }), end()],
    [done(0, { ...call(1), status: 'incomplete' }), end()], [done(0, call(1, '[]')), end()],
    [added(0, call(1)), done(0, { ...call(1), name: '' }), end()],
    [added(0, call(1)), done(0, { ...call(1), call_id: '' }), end()],
    [done(0, call(1)), { type: 'error', message: 'failed' }],
  ]) {
    const { finish, chunks, replayState } = assemble(...events)
    assert.equal(finish.kind, 'error')
    assert.equal(replayState, undefined)
    assert.ok(!chunks.some(chunk => chunk.type === 'block-end' && chunk.block.type === 'tool-call'))
  }
})

test('reasoning summaries and phase survive a stateless full replay on the original provider', () => {
  const step = { id: 'rs_1', type: 'reasoning', summary: ['one', 'two'].map(text => ({ type: 'summary_text', text })) }
  const outputs = [{ ...step, encrypted_content: 'opaque' }, { ...message('m1', text('wait')), phase: 'commentary' },
    call(1), { ...message('m2', text('done')), phase: 'final_answer' }]
  const result = assemble(added(0, { ...step, summary: [] }),
    { type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', summary_index: 0, delta: 'one' },
    { type: 'response.reasoning_summary_text.done', item_id: 'rs_1', summary_index: 0, text: 'one' },
    { type: 'response.reasoning_summary_part.done', item_id: 'rs_1', summary_index: 1, part: step.summary[1] },
    done(0, step), done(1, outputs[1]), done(2, outputs[2]), done(3, outputs[3]), end(outputs))
  assert.equal(result.blocks[0].text, 'one\n\ntwo')
  assert.equal(result.chunks.filter(c => c.type === 'reasoning-delta').map(c => c.text).join(''), 'one\n\ntwo')
  assert.equal(result.replayState.blocks.length, result.blocks.length)
  const assistant = result.assembler.message({ provider: route.provider, model: route.model, replayState: result.replayState })
  const messages = [user('q'), assistant, user('next')]
  const full = request(messages)
  assert.deepEqual(full.input.map(i => i.phase ?? i.role ?? i.type),
    ['user', 'reasoning', 'commentary', 'function_call', 'final_answer', 'user'])
  assert.deepEqual(full.input[1], { type: 'reasoning', encrypted_content: 'opaque', summary: step.summary })
  const state = commitContinuation(request([messages[0]]), end(outputs).response, 's')
  assert.equal(continuationBody(full, state, 's').previous_response_id, 'resp_a')
  for (const opts of [{ provider: 'different' }, { model: 'other' }, { source: 'plugin' }, { baseURL: 'https://other.invalid' }]) {
    const wire = JSON.stringify(request(messages, opts))
    assert.doesNotMatch(wire, /opaque|summary_text|commentary/)
  }
  assert.equal(commitContinuation(request([]), end([call(1, '[]')]).response, 's'), null)
})

test('DSH native tool ids, auxiliary cache keys and stop options are handled at the provider boundary', () => {
  const body = request([
    { role: 'assistant', content: [{ type: 'tool-call', name: 'lookup', id: 'a|fc_1', arguments: '{}' }] },
    { role: 'tool', content: [], toolCallId: 'a|fc_1' },
  ])
  assert.deepEqual(body.input.map(x => x.call_id), ['a', 'a'])
  assert.notEqual(promptCacheKey('x/y'), promptCacheKey('x-y'))
  assert.notEqual(promptCacheKey('s', 'compaction'), promptCacheKey('s'))
  assert.throws(() => request([], { stop: ['END'] }), { code: 'UNSUPPORTED_OPTION' })
})

test('usage is disjoint and malformed counters cannot corrupt DSH accounting', () => {
  const result = assemble(end([message('m', text('ok'))], { usage: {
    input_tokens: 120, input_tokens_details: { cached_tokens: 100, cache_write_tokens: 4 },
    output_tokens: 45, output_tokens_details: { reasoning_tokens: 40 }, total_tokens: 165,
  } }))
  assert.deepEqual(result.usage, {
    inputTokens: 16, cacheReadTokens: 100, cacheWriteTokens: 4, outputTokens: 45, reasoningTokens: 40, totalTokens: 165,
  })
  assert.equal(result.chunks.at(-2).type, 'usage')
  assert.deepEqual(usageOf({ prompt_tokens: 4, completion_tokens: 2 }), { inputTokens: 4, outputTokens: 2, totalTokens: 6 })
  assert.deepEqual(usageOf({ input_tokens: 4, input_tokens_details: { cached_tokens: 9 }, output_tokens: 3, total_tokens: 2 }),
    { inputTokens: 4, outputTokens: 3 })
  assert.equal(usageOf({ input_tokens: -2, output_tokens: 3.3 }), undefined)
})

test('Codex wrapped errors preserve DSH request id, retry hints and provider codes without echoing the key', () => {
  const failure = assemble({ type: 'error', status: 429, headers: { 'X-Request-ID': 'req_a' },
    error: { headers: { 'Retry-After': '2' }, message: 'limit for test-key' } }).finish.failure
  assert.deepEqual(failure, { code: 'RATE_LIMIT', message: 'limit for [redacted]', status: 429, requestId: 'req_a', providerRetryAfterMs: 2000 })
  for (const headers of [{ 'retry-after-ms': '1500' }, { 'Retry-After': '1.5' }]) {
    assert.equal(assemble({ type: 'error', status: 429, headers }).finish.failure.providerRetryAfterMs, undefined)
  }
  for (const [code, expected] of [['context_length_exceeded', 'CONTEXT_WINDOW_EXCEEDED'], ['insufficient_quota', 'QUOTA'],
    ['invalid_api_key', 'AUTH'], ['server_error', 'SERVER']]) {
    assert.equal(assemble({ type: 'response.failed', response: { error: { code } } }).finish.failure.code, expected)
  }
})

test('provider honors exact model reasoning labels and cache policy', () => {
  const body = (profile, reasoningEffort) => buildCreateBody({ verbosity: '' }, { ...route, sessionId: 's', messages: [user('test')], reasoningEffort },
    { transport: 'websocket', profile }).body
  assert.deepEqual(body({ models: [{ id: 'test', reasoningEfforts: { high: 'custom-high' } }] }, 'high').reasoning,
    { effort: 'custom-high', summary: 'auto' })
  assert.deepEqual(body({ modelOverrides: { test: { reasoningEfforts: { off: 'none' } } } }, 'off').reasoning, { effort: 'none' })
  assert.equal(body({ cacheRetention: 'none' }).prompt_cache_key, undefined)
  assert.equal(body({ models: [{ id: 'test', reasoningEfforts: false }] }, 'high').reasoning, undefined)
  assert.deepEqual(body({}, undefined).reasoning, { summary: 'auto' })
  assert.equal(body({}, 'minimal').reasoning.effort, 'minimal')
  assert.throws(() => body({}, 'unrecognized'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
})

test('only output_item.done can authorize a function, not arguments.done or a terminal snapshot', () => {
  const addedCall = added(0, call(1, ''))
  const args = { type: 'response.function_call_arguments.done', output_index: 0, arguments: '{}' }
  const delta = { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}' }
  for (const events of [[addedCall, args, end()], [addedCall, delta, end()], [addedCall, args, end([call(1)])],
    [end([call(1)])], [addedCall, args, done(0, call(1, '')), end()], [addedCall, args, { type: 'response.completed' }]]) {
    const result = assemble(...events)
    assert.equal(result.finish.kind, 'error')
    assert.deepEqual(result.blocks, [])
  }
  const verified = assemble(addedCall, delta, args, done(0, call(1)), end())
  assert.equal(verified.finish.kind, 'tool-calls')
  assert.equal(verified.blocks[0].arguments, call(1).arguments)
  assert.deepEqual(verified.batches.slice(0, 3), [[], [], []])
})

test('explicit Responses Lite emits AdditionalTools, all_turns reasoning, stable IDs and incremental tool additions', () => {
  const custom = { ...route, model: 'company/custom-alias' }
  const sum = { name: 'sum', description: 'add', parameters: { type: 'object', properties: {} } }
  const extra = { name: 'extra', description: 'late', parameters: { type: 'object', properties: {} } }
  const build = (messages, tools, overrides = {}) => buildCreateBody(
    { verbosity: '', ...custom, responsesLite: true, ...overrides },
    { ...custom, sessionId: 's', reasoningEffort: 'high', messages, tools, ...overrides },
    { transport: 'websocket' },
  )
  const system = { role: 'system', content: [{ type: 'text', text: 'rules' }] }
  const turn1 = build([system, user('hi')], [sum])
  assert.equal(turn1.responsesLite, true)
  assert.equal(turn1.body.tools, undefined)
  assert.equal(turn1.body.parallel_tool_calls, false)
  assert.deepEqual(turn1.body.reasoning, { effort: 'high', summary: 'auto', context: 'all_turns' })
  assert.deepEqual(turn1.body.include, ['reasoning.encrypted_content'])
  assert.equal(turn1.body.input[0].type, 'additional_tools')
  assert.equal(turn1.body.input[0].role, 'developer')
  assert.match(turn1.body.input[0].id, /^at_[0-9a-f-]{36}$/)
  assert.deepEqual(turn1.body.input[0].tools, [{ type: 'namespace', name: 'functions', description: '',
    tools: [{ type: 'function', name: 'sum', description: 'add', parameters: { type: 'object', properties: {} }, strict: false }] }])
  assert.equal(turn1.body.input[1].role, 'developer')
  assert.match(turn1.body.input[1].id, /^msg_[0-9a-f-]{36}$/)
  // Same thread + content produces identical deterministic IDs; different thread changes them.
  assert.equal(build([system, user('hi')], [sum]).body.input[0].id, turn1.body.input[0].id)
  assert.notEqual(build([system, user('hi')], [sum], { sessionId: 'other' }).body.input[0].id, turn1.body.input[0].id)
  // Namespace on function_call survives streaming, continuation commit, and full replay.
  const nsCall = { ...call(1), namespace: 'functions' }
  const mapper = new ResponseStreamMapper(custom, 'test-key')
  const assembler = new BlockAssembler()
  const accumulator = new AssistantStreamAccumulator()
  const events = [done(0, nsCall), end([nsCall])]
  for (const [time, chunk] of events.flatMap(e => mapper.handleEvent(e)).entries()) {
    assembler.push(accumulator.push({ time, chunk }).chunk)
  }
  const assistant = assembler.message({ provider: custom.provider, model: custom.model, replayState: assembler.replayState })
  const state = commitContinuation(turn1.body, end([nsCall]).response, 's')
  // Mid-session DSH tool-addition emits an incremental AdditionalTools item without mutating input[0].
  const addition = { role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-addition', toolName: 'extra' }] }
  const turn2 = build([system, user('hi'), assistant, { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '2' }] }, addition], [sum, extra])
  assert.deepEqual(turn2.body.input[0], turn1.body.input[0])
  assert.equal(turn2.body.input[3].namespace, 'functions')
  assert.equal(turn2.body.input.at(-1).type, 'additional_tools')
  assert.equal(turn2.body.input.at(-1).tools[0].tools[0].name, 'extra')
  const delta = continuationBody(turn2.body, state, 's')
  assert.equal(delta.previous_response_id, 'resp_a')
  assert.deepEqual(delta.input.map(i => i.type), ['function_call_output', 'additional_tools'])
  // Remove-then-re-add keeps input[0] stable and emits incremental AdditionalTools at the post-removal addition.
  const removal = { role: 'developer', source: { kind: 'tool-registry' }, content: [{ type: 'tool-removal', toolName: 'extra' }] }
  const readded = build([system, user('hi'), assistant, { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '2' }] },
    addition, removal, addition], [sum, extra])
  assert.deepEqual(readded.body.input[0], turn1.body.input[0])
  assert.equal(readded.body.input.filter(i => i.type === 'additional_tools').length, 2)
  assert.equal(readded.body.input.at(-1).tools[0].tools[0].name, 'extra')
  // Explicit provider opt-out or automatic standardResponses fallback restores standard Responses.
  for (const flag of [{ responsesLite: false }, { standardResponses: true }]) {
    const fallback = build([system, user('hi'), assistant,
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '2' }] }], [sum], flag)
    assert.equal(Object.hasOwn(fallback.body.input.find(item => item.type === 'function_call'), 'namespace'), false)
    assert.equal(fallback.responsesLite, false)
    assert.equal(fallback.body.parallel_tool_calls, true)
    assert.equal(fallback.body.tools.length, 1)
    assert.equal(fallback.body.reasoning.context, undefined)
  }
})
