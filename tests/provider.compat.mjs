// Run with dsh-plugin-tools compat exec. Use the selected host's actual llm/stream
// waterfall, prepared calls, assistant assembly and native Node WebSocket client.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { apply } from '../lib/index.js'

assert.ok(process.env.DSH_CLI && process.env.DSH_HOME, 'Use dsh-plugin-tools compat exec')
const host = createRequire(process.env.DSH_CLI)
const load = name => import(pathToFileURL(host.resolve(name)))
const { Context } = await load('@deepseek-ai/cordis')
const { default: LlmRuntime, LlmAdapter, BlockAssembler, AssistantStreamAccumulator, createToolResultMessage, resolveRetryPolicy } =
  await load('@deepseek-ai/dsh-llm')
const { WebSocketServer } = host('ws')
const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/v1/responses' })
await once(server, 'listening')
const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
const provider = 'demo-relay'
const model = 'custom-model'
const ctx = new Context()
const llm = new LlmRuntime(ctx)
const actions = []
const requests = []
const connections = []
server.on('connection', (socket, req) => {
  connections.push(socket)
  socket.on('message', raw => {
    requests.push({ body: JSON.parse(raw), socket, headers: req.headers })
    const action = actions.shift()
    if (action) action(socket)
    else socket.close()
  })
})
const send = (...events) => socket => {
  for (const event of events) socket.send(JSON.stringify(event))
}
const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
const message = text => ({ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] })
const completed = (id, output) => ({ type: 'response.completed', response: { id, status: 'completed', output } })
const confirmed = (id, output) => [...output.map((item, output_index) => ({ type: 'response.output_item.done', output_index, item })), completed(id, output)]
const tools = [{ name: 'add', description: 'example', parameters: { type: 'object', properties: {} } }]
const disposers = []
const agents = new Map()
let onDelta
const profile = { baseURL, apiKeyEnv: 'RELAY_KEY', api: 'openai-responses' }
let key = 'offline-test-key'
let handler
try {
  class Route extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, defaultMaxTokens: 256, reasoning: { efforts: [{ id: 'high', name: 'High' }] } }
    }
    stream() { throw Error('unexpected native dispatch') }
  }
  disposers.push(llm.registerAdapter([provider], new Route()))
  disposers.push(llm.registerConfigurableProviders([{
    provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider], displayName: 'Demo relay',
  }]))
  const system = { ...user('Startup prefix'), role: 'system' }
  const prompt = { assemble: async () => ({ tools, contexts: [{ text: 'not sent' }],
    ...(host('@deepseek-ai/dsh-llm/package.json').version.startsWith('0.2.')
      ? { sections: [{ text: 'Startup {{word}}' }], variables: { word: 'prefix' } }
      : { systemUpdates: () => [{ message: system }] }) }) }
  apply({
    llm, on: (name, listener) => disposers.push(ctx.on(name, listener)),
    effect: (setup, label) => disposers.push(ctx.effect(setup, label)),
    webServer: { register(route) { handler = route.handler; return () => {} } },
    settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { [provider]: profile } } }] },
    get: name => name === 'systemPrompt' ? prompt
      : name === 'agents' ? { list: () => [...agents.values()], get: id => agents.get(id) }
      : name === 'credentials' ? { resolve: async ref => ref === 'RELAY_KEY' ? { value: key } : undefined } : undefined,
  }, { transport: 'websocket' })

  const configure = async patch => {
    const res = { setHeader() {}, end(value) { this.body = JSON.parse(value) } }
    await handler({ method: 'POST', on(event, cb) {
      if (event === 'data') cb(Buffer.from(JSON.stringify({ provider, ...patch })))
      if (event === 'end') cb()
    } }, res)
    assert.equal(res.statusCode, 200)
    return res.body
  }
  const mode = async enabled => {
    const body = await configure({ enabled, responsesLite: true })
    assert.equal(body.providers.find(row => row.provider === provider).enabled, enabled)
  }
  const bypass = () => ctx.waterfall('llm/stream', { provider, model, messages: [] }, () => 'native')
  assert.equal(await bypass(), 'native')
  await mode(true)

  async function run(messages, options = {}) {
    const signal = options.signal ?? AbortSignal.timeout(4000)
    const prepared = await llm.prepareCall({ provider, model, reasoningEffort: options.reasoningEffort }, signal)
    const assembler = new BlockAssembler()
    const log = new AssistantStreamAccumulator()
    const stream = prepared.stream(Object.freeze({
      ...prepared.config, messages: Object.freeze([...messages]), sessionId: 'test-thread', tools, ...options, signal,
    }))
    for await (const chunk of stream) {
      assembler.push(log.push({ time: Date.now(), chunk }).chunk)
      if (onDelta && chunk.type === 'text-delta') { const callback = onDelta; onDelta = undefined; callback() }
      if (chunk.type === 'finish') break
    }
    assert.ok(log.snapshot().length)
    return assembler
  }
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' }
  const call = { type: 'function_call', id: 'fc_one', call_id: 'call_1', name: 'add', arguments: '{}' }
  const events = [reasoning, call].flatMap((item, output_index) => [
    { type: 'response.output_item.added', output_index, item: { ...item, arguments: '' } },
    { type: 'response.output_item.done', output_index, item },
  ])
  actions.push(send({ type: 'response.created', response: { id: 'response1' } }, ...events, completed('response1', [])))
  const messages = [user('first')]
  const first = await run(messages)
  assert.equal(first.finish.kind, 'tool-calls', JSON.stringify(first.finish))
  assert.equal(first.replayState.response.codexWsPath, 'ws-new')
  assert.equal(first.blocks()[1].id, 'call_1')
  const { headers, body } = requests[0]
  assert.equal(headers.authorization, 'Bearer offline-test-key')
  assert.match(headers['user-agent'], /^dsh-codex-ws\//)
  assert.equal(headers['openai-beta'], 'responses_websockets=2026-02-06')
  assert.match(headers['session-id'], /^cws_[A-Za-z0-9_-]{43}$/)
  assert.notEqual(headers['session-id'], 'test-thread', 'the native adapter already owns this key')
  assert.equal(headers['thread-id'], headers['session-id'])
  assert.equal(body.prompt_cache_key, headers['session-id'])
  assert.equal(body.type, 'response.create')
  assert.equal(body.max_output_tokens, undefined)
  assert.equal(body.store, false)
  assert.equal(body.model, model)
  assert.equal(body.tools, undefined)
  assert.equal(body.input[0].tools[0].tools[0].name, 'add')
  assert.equal(body.stream, true)
  assert.equal(body.background, undefined)
  messages.push(first.message({ provider, model, replayState: first.replayState }))
  messages.push(createToolResultMessage({ callId: first.blocks()[1].id, content: user('3').content, isError: false }))

  actions.push(send(completed('title', [message('title')])))
  const title = await run([user('title')], { purpose: 'session-title' })
  assert.equal(title.finish.kind, 'stop')
  assert.notEqual(requests[1].socket, requests[0].socket)
  assert.notEqual(requests[1].body.prompt_cache_key, body.prompt_cache_key)

  actions.push(send(completed('response2', [message('ok')])))
  const second = await run(messages)
  assert.equal(second.finish.kind, 'stop')
  assert.equal(second.replayState.response.codexWsPath, 'ws-delta')
  assert.equal(second.blocks()[0].text, 'ok')
  assert.equal(requests[2].socket, requests[0].socket)
  assert.equal(requests[2].body.previous_response_id, 'response1')
  assert.deepEqual(requests[2].body.input, [{ type: 'function_call_output', call_id: 'call_1', output: '3' }])

  messages.push(second.message({ provider, model, replayState: second.replayState }), user('again'))
  actions.push(send({ type: 'codex.response.metadata', headers: { 'x-models-etag': 'offline' } },
    { type: 'error', status: 400, error: { code: 'previous_response_not_found' } }),
    send(completed('response3', [message('recovered')])))
  const third = await run(messages)
  assert.equal(third.replayState.response.codexWsPath, 'ws-retry')
  assert.equal(third.blocks()[0].text, 'recovered')
  assert.equal(requests[3].body.previous_response_id, 'response2')
  assert.notEqual(requests[3].socket, requests[4].socket)
  assert.equal(requests[4].body.previous_response_id, undefined)
  assert.equal(requests[4].body.input[2].encrypted_content, 'opaque')
  assert.equal(requests[4].body.input.at(-1).content[0].text, 'again')
  assert.equal(requests[4].headers['session-id'], headers['session-id'])

  key = 'rotated-test-key'
  actions.push(send(completed('rotated', [message('rotated')])))
  assert.equal((await run(messages)).blocks()[0].text, 'rotated')
  assert.notEqual(requests[5].socket, requests[4].socket)
  assert.equal(requests[5].headers.authorization, 'Bearer rotated-test-key')
  assert.equal(requests[5].body.previous_response_id, undefined)

  const abort = new AbortController()
  actions.push(socket => {
    socket.send(JSON.stringify({ type: 'response.created', response: { id: 'aborted' } }))
    setImmediate(() => abort.abort())
  })
  assert.equal((await run([user('abort')], { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(4000)]) })).finish.kind, 'aborted')
  const empty = completed('empty', [])
  empty.response.usage = { input_tokens: 21, output_tokens: 0 }
  actions.push(socket => socket.close(1012, 'restart'), send(empty))
  const closed = await run([user('close')])
  assert.equal(closed.finish.kind, 'stop')
  assert.deepEqual(closed.blocks(), [])
  assert.equal(closed.usage.totalTokens, 21)
  assert.equal(closed.replayState.response.codexWsPath, 'ws-retry')
  assert.notEqual(requests[6].socket, requests[7].socket)
  assert.notEqual(requests[7].socket, requests[8].socket)
  assert.deepEqual(requests[7].body.input, requests[8].body.input)
  assert.equal(actions.length, 0)
  assert.equal(requests.length, 9)
  assert.equal(body.service_tier, undefined)
  for (const [fast, expected] of [['fast', 'priority'], ['ultrafast', 'ultrafast'], ['disabled', undefined]]) {
    const res = { setHeader() {}, end() {} }
    await handler({ method: 'POST', on(event, cb) {
      if (event === 'data') cb(Buffer.from(JSON.stringify({ provider, fast, transport: 'auto' })))
      if (event === 'end') cb()
    } }, res)
    assert.equal(res.statusCode, 200)
    actions.push(send(completed(fast, [message(fast)])))
    assert.equal((await run([user('speed')])).finish.kind, 'stop')
    assert.equal(requests.at(-1).body.service_tier, expected)
  }
  const policy = resolveRetryPolicy(undefined, 'offline')
  assert.equal(policy.mode, 'normal')
  const failure = { type: 'error', status: 503, error: { code: 'server_error', message: 'server unavailable' } }
  const used = { input_tokens: 90000, input_tokens_details: { cached_tokens: 80000 }, output_tokens: 4 }
  const beforeFailures = requests.length
  actions.push(send(failure), send(completed('recovered', [message('ok')])),
    send({ type: 'response.in_progress', response: { usage: used } }, failure))
  const unmetered = await run([user('preflight')])
  assert.equal(unmetered.finish.kind, 'stop')
  assert.notEqual(requests[beforeFailures].socket, requests[beforeFailures + 1].socket)
  const metered = await run([user('metered')])
  assert.equal(metered.finish.failure.code, 'CODEX_REPLAY_BLOCKED')
  assert.ok(!policy.retryableCodes.includes(metered.finish.failure.code))
  assert.equal(metered.usage.cacheReadTokens, 80000)
  assert.equal(metered.usage.inputTokens, 10000)
  assert.equal(requests.length, beforeFailures + 3)

  // Make a real WS round trip through this runtime’s block assembler and history writer.
  await configure({ model, allowPersistent: true })
  const persistent = { model, sessionId: 'persistent-thread', persistent: true }
  await configure(persistent)
  const clock = [{ type: 'reasoning_deadline', id: 'rd', deadline: '2026-12-08T14:00:00Z', reason: 'activated' },
    { type: 'clock_call', id: 'cc', call_id: 'time' },
    { type: 'clock_call_output', id: 'co', call_id: 'time', output: '2026-12-07T14:20:00Z' }]
  const persistentInput = [{ ...user('rules'), role: 'system' }, user('work')]
  const scope = { sessionId: persistent.sessionId, reasoningEffort: 'high' }
  actions.push(send(...confirmed('persistent-call', [...clock, reasoning, call])))
  const timed = await run(persistentInput, scope)
  assert.equal(timed.finish.kind, 'tool-calls')
  assert.equal(requests.at(-1).body.generate, undefined)
  assert.deepEqual(requests.at(-1).body.reasoning, { experimental: { persistent: { deadline: '24h' } } })
  assert.deepEqual(requests.at(-1).body.input[0].tools.at(-1), { type: 'clock' })
  persistentInput.push(timed.message({ provider, model, replayState: timed.replayState }),
    createToolResultMessage({ callId: 'call_1', content: user('3').content, isError: false }))
  actions.push(send({ type: 'error', status: 400, error: { code: 'previous_response_not_found' } }),
    send(completed('persistent-result', [message('done')])))
  assert.equal((await run(persistentInput, scope)).finish.kind, 'stop')
  assert.equal(requests.at(-2).body.previous_response_id, 'persistent-call')
  assert.deepEqual(requests.at(-2).body.input, [{ type: 'function_call_output', call_id: 'call_1', output: '3' }])
  assert.equal(requests.at(-1).body.previous_response_id, undefined)
  assert.deepEqual(requests.at(-1).body.input.slice(3, 6), clock)
  actions.push(send(completed('aux', [message('title')])))
  await run([user('title')], { ...scope, purpose: 'session-title' })
  assert.equal(requests.at(-1).body.reasoning.effort, 'high')
  const rejected = { type: 'error', status: 400, error: { message: 'Unsupported tool type: clock' } }
  const localInput = [user('local time')]
  actions.push(send({ type: 'response.in_progress', response: { usage: used } }, rejected))
  const charged = await run(localInput, scope)
  assert.equal(charged.finish.kind, 'error')
  assert.ok(requests.at(-1).body.input[0].tools.some(tool => tool.type === 'clock'))
  const beforeClock = requests.length
  actions.push(send(rejected), send(...confirmed('local-call', [reasoning, call])))
  const local = await run(localInput, scope)
  assert.equal(local.finish.kind, 'tool-calls')
  assert.equal(requests.length, beforeClock + 2)
  assert.ok(requests.at(-2).body.input[0].tools.some(tool => tool.type === 'clock'))
  assert.deepEqual(requests.at(-1).body.reasoning, { effort: 'disabled' })
  assert.deepEqual(requests.at(-1).body.input[0].tools.map(tool => tool.type), ['namespace'])
  const reminder = requests.at(-1).body.input.at(-1)
  assert.match(reminder.content[0].text, /current_time_reminder/)
  localInput.push(local.message({ provider, model, replayState: local.replayState }),
    createToolResultMessage({ callId: 'call_1', content: user('3').content, isError: false }))
  actions.push(send(completed('local-finish', [message('finished')])))
  const resumed = await run(localInput, scope)
  assert.equal(resumed.finish.kind, 'stop')
  assert.equal(resumed.replayState.response.codexWsClock.deadline, local.replayState.response.codexWsClock.deadline)
  assert.equal(requests.at(-1).body.previous_response_id, 'local-call')
  assert.deepEqual(requests.at(-1).body.input.map(i => i.type), ['function_call_output', 'message'])
  key = 'new-account'
  actions.push(send(completed('hosted-again', [message('hosted')])))
  await run([user('new account')], scope)
  assert.equal(requests.at(-1).body.input[0].tools.at(-1).type, 'clock', 'the new credential has its own capability')
  await configure({ model, allowPersistent: false })
  actions.push(send(completed('normal', [message('normal')])))
  await run(persistentInput, scope)
  assert.equal(requests.at(-1).body.reasoning.effort, 'high')
  assert.deepEqual(requests.at(-1).body.input[0].tools.map(t => t.type), ['namespace'])
  assert.equal(requests.at(-1).body.input.some(item => item.type === 'reasoning_deadline'), false)
  // Exercise the actual plugin registration, prepared call and idle WS handoff on loopback.
  await configure({ transport: 'auto', fast: 'disabled' })
  const sessionId = 'startup-test'
  const agent = { session: { id: sessionId }, status: 'idle', model: { current: () => ({ provider, model }) },
    inbox: { nextTurn: [], nextStep: [] } }
  const warmed = Promise.withResolvers()
  actions.push(socket => { send(completed('warm-ready', []))(socket); warmed.resolve() },
    send(completed('real-turn', [message('answer')])))
  await ctx.serial('agent/created', { agent, source: 'startup' })
  const timeout = setTimeout(() => warmed.reject(new Error('missing startup WS frame')), 4000)
  try { await warmed.promise } finally { clearTimeout(timeout) }
  const before = requests.at(-1)
  assert.equal(before.body.generate, false)
  assert.equal(before.body.input[0].type, 'additional_tools')
  assert.equal(before.body.input[1].role, 'developer')
  assert.deepEqual(before.body.input[1].content, [{ type: 'input_text', text: 'Startup prefix' }])
  agent.status = 'running'
  const firstTurn = await run([system, user('actual user prompt')], { sessionId })
  assert.equal(firstTurn.finish.kind, 'stop')
  assert.equal(requests.at(-1).socket, before.socket)
  assert.equal(requests.at(-1).body.previous_response_id, 'warm-ready')
  assert.equal(requests.at(-1).body.prompt_cache_key, before.body.prompt_cache_key)
  assert.equal(requests.at(-1).body.input.length, 1)
  assert.equal(requests.at(-1).body.input[0].role, 'user')
  await ctx.serial('agent/disposed', { agent })
  // Feed an actual inbox event after the first delivered delta. WS and DSH's
  // accumulator are both real; the isolated Agent supplies only queue and log APIs.
  const thread = 'steering-thread', baseInput = [user('original')]
  const steerOptions = { sessionId: thread }
  const queued = [], history = []
  const session = { id: thread, append(type, m, op) {
    assert.equal(type, 'user/message'); assert.equal(op.surfaceOp, 'append'); history.push(m)
  } }
  const steerer = { session, status: 'running', model: { current: () => ({ provider, model }) },
    inbox: { nextTurn: [], nextStep: queued, remove(id) { assert.equal(queued[0].id, id); queued.shift(); return true } } }
  agents.set(thread, steerer)
  let occurrence = 0
  const newUpdate = () => ({ ...user('focus on tests'), source: { kind: 'user' }, id: 'followup-' + ++occurrence })
  let update = newUpdate()
  const addSteer = () => {
    queued.push(update)
    ctx.emit('session/event', session, { type: 'agent/inbox/spliced', data: { target: 'next-step', inserted: [update] } })
  }
  const created = id => ({ type: 'response.created', response: { id } })
  const steer = { id: 'steer_1', previous_response_id: 'origin' }
  const accepted = { type: 'response.steer.accepted', steer }
  const steerUsage = (event, input_tokens) => ({ ...event, response: { ...event.response, usage: { input_tokens, output_tokens: 4,
    input_tokens_details: { cached_tokens: 10 } } } })
  const earlier = steerUsage({ type: 'response.incomplete', response: { id: 'origin', status: 'incomplete',
    incomplete_details: { reason: 'steered' }, output: [message('before')] } }, 100)
  await configure({ transport: 'websocket', steering: true })
  for (const final of [earlier, steerUsage(completed('origin', [message('before')]), 100)]) {
    update = newUpdate()
    const count = requests.length
    onDelta = addSteer
    actions.push(send(created('origin'), { type: 'response.output_text.delta', output_index: 0, content_index: 0,
      item_id: 'msg_1', delta: 'before' }), send(accepted, final, created('successor'), steerUsage(completed('successor', [message('after')]), 125)))
    const guided = await run(baseInput, steerOptions)
    assert.equal(guided.finish.kind, 'stop', JSON.stringify(guided.finish))
    assert.equal(requests.length - count, 2, 'no extra create for an implicit continuation')
    assert.equal(requests.at(-2).socket, requests.at(-1).socket)
    assert.deepEqual(requests.at(-1).body, { type: 'response.steer', previous_response_id: 'origin', input: 'focus on tests' })
    assert.deepEqual(guided.blocks().map(b => b.text), ['before', 'after'])
    assert.equal(guided.replayState.response.responseId, 'successor')
    assert.equal(guided.replayState.response.codexWsSteered, true)
    assert.deepEqual(guided.replayState.response.codexWsSteerUsage, { total: 233, priorTokens: 104 })
    assert.equal(guided.replayState.response.codexWsBinding, undefined)
    assert.equal(guided.usage.totalTokens, 233)
    assert.equal(guided.usage.cacheReadTokens, 20)
    assert.deepEqual(queued, [])
    assert.deepEqual(history.splice(0), [update])
  }
  update = newUpdate()
  queued.push(update)
  actions.push(send(created('origin')), send(accepted, { type: 'response.steer.failed', steer, error: { code: 'steering_not_supported' } },
    completed('origin', [message('unmodified')])))
  assert.equal((await run(baseInput, steerOptions)).finish.kind, 'stop')
  assert.deepEqual(queued, [update]); assert.deepEqual(history, [])
  await configure({ transport: 'auto' })
  const finalBefore = steerUsage(completed('origin', [message('before')]), 100)
  for (const [predecessor, loseSuccessor, change] of [
    [earlier, socket => socket.close(1000)],
    [finalBefore, send({ type: 'response.steer.failed', steer, error: { code: 'response_not_found' } })],
    [earlier, null, 'edit'],
    [finalBefore, null, 'withdraw'],
  ]) {
    if (!queued.length) { update = newUpdate(); queued.push(update) }
    const at = requests.length
    const edited = { ...update, content: user('edited followup').content }
    const expected = change === 'edit' ? [edited] : change === 'withdraw' ? [] : [update]
    actions.push(send(created('origin')), socket => {
      send(accepted, predecessor)(socket)
      if (loseSuccessor) { loseSuccessor(socket); return }
      // The pong follows the predecessor on the same connection. Change the
      // actual inbox before allowing the server's buffered successor to arrive.
      socket.once('pong', () => {
        queued.splice(0, 1, ...expected)
        ctx.emit('session/event', session, { type: 'agent/inbox/spliced',
          data: { target: 'next-step', removedCount: 1, inserted: expected } })
        send(created('stale'), { type: 'response.output_text.delta', response_id: 'stale', output_index: 0, delta: 'stale text' },
          { type: 'response.output_item.done', response_id: 'stale', output_index: 1, item: call },
          steerUsage(completed('stale', [message('stale text'), call]), 900))(socket)
      })
      socket.ping()
    })
    const saved = await run(baseInput, steerOptions)
    assert.equal(saved.finish.kind, 'stop', JSON.stringify(saved.finish))
    assert.equal(saved.replayState.response.responseId, 'origin')
    assert.equal(saved.replayState.response.codexWsSteerFallback, predecessor === earlier ? 'steered' : 'completed')
    assert.equal(saved.replayState.response.codexWsSteered, undefined)
    assert.equal(saved.replayState.response.codexWsBinding, undefined)
    assert.deepEqual(saved.blocks().map(b => b.text), ['before'])
    assert.equal(saved.usage.totalTokens, 104)
    assert.equal(requests.length, at + 2)
    assert.deepEqual(queued, expected); assert.deepEqual(history, [])
    // The native step claims the edited input. Withdrawal leaves a later,
    // independent request with no trace of the removed input.
    const next = queued.shift() ?? user('independent request')
    const nextInput = [...baseInput, saved.message({ provider, model, replayState: saved.replayState }), next]
    actions.push(send(completed('native-followup', [message('after')])))
    assert.equal((await run(nextInput, steerOptions)).finish.kind, 'stop')
    assert.equal(requests.length, at + 3)
    assert.notEqual(requests[at].socket, requests[at + 2].socket)
    assert.equal(requests[at + 2].body.previous_response_id, undefined)
    const sentInput = JSON.stringify(requests[at + 2].body.input)
    assert.equal(sentInput.split(next.content[0].text).length, 2)
    assert.doesNotMatch(sentInput, /stale text|call_1/)
    if (change) assert.doesNotMatch(sentInput, /focus on tests/)
    assert.deepEqual(queued, []); assert.deepEqual(history, [])
  }
  update = newUpdate()
  queued.push(update)
  actions.push(send(created('origin')), send(accepted, ...confirmed('origin', [call]), { type: 'response.steer.pending', steer }))
  const waiting = await run(baseInput, steerOptions)
  assert.equal(waiting.finish.kind, 'tool-calls')
  const continued = [...baseInput, waiting.message({ provider, model, replayState: waiting.replayState }),
    createToolResultMessage({ callId: 'call_1', content: user('5').content, isError: false }), queued.shift()]
  actions.push(send(completed('tools-finished', [message('ok')])))
  assert.equal((await run(continued, steerOptions)).finish.kind, 'stop')
  assert.equal(requests.at(-1).socket, requests.at(-2).socket)
  assert.equal(requests.at(-1).body.previous_response_id, 'origin')
  assert.deepEqual(requests.at(-1).body.input, [{ type: 'function_call_output', call_id: 'call_1', output: '5' }])
  const count = requests.length
  for (const item of [{ ...update, source: { kind: 'tool-jobs' } }, { ...update, content: [...update.content, { type: 'image' }] }]) {
    queued.push(item)
    actions.push(send(created('plain'), completed('plain', [message('normal')])))
    assert.equal((await run(baseInput, steerOptions)).finish.kind, 'stop')
    assert.equal(queued.shift(), item)
  }
  await configure({ steering: false })
  queued.push(update)
  actions.push(send(created('plain'), completed('plain', [message('normal')])))
  await run(baseInput, steerOptions)
  assert.equal(requests.length, count + 3)
  assert.deepEqual(queued, [update])
  console.log('WS steer: inline, completion race, acknowledged failure, stale successors after editing or withdrawal, pending tool result and disabled routes passed')
  await mode(false)
  assert.equal(await bypass(), 'native')
  console.log('DSH', host('@deepseek-ai/dsh-llm/package.json').version, 'startup prewarm, llm/stream, tool/metadata recovery, key rotation, speed tiers, metered retry guard and Persistent passed')
} finally {
  for (const dispose of disposers.reverse()) await dispose()
  for (const socket of connections) socket.terminate()
  server.close()
  await once(server, 'close')
}
