import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
import { buildCreateBody } from '../src/features/responses.ts'
import { configFingerprint } from '../src/features/continuation.ts'
import { EFFORTS, MODEL_DEFAULTS, modelEfforts } from '../src/shared/contracts.ts'

function setup(ids = ['openai', 'relay']) {
  let listener, handler
  const profiles = Object.fromEntries(ids.map(id => [id, { api: 'openai-responses', apiKeyEnv: 'TEST_KEY' }]))
  apply({
    on: (_, fn) => { listener = fn }, effect: (fn) => fn(),
    webServer: { register: (entry) => { handler = entry.handler } },
    llm: {
      listProviders: () => Object.keys(profiles).map(id => ({ id })),
      listConfigurableProviders: () => Object.keys(profiles).map(provider => ({
        provider, settingsNs: 'llm-pi-ai', settingsPath: ['providers', provider],
      })),
    },
    settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: profiles } }] },
  }, { apiKey: 'test-only', baseURL: 'https://example.invalid/v1' })
  return {
    profiles,
    stream: (provider = 'openai', model = 'test', options = {}) => listener({ provider, model, messages: [], tools: [], ...options }, () => 'next'),
    async save(body, status = 200) {
      const result = await this.request(body)
      assert.equal(result.status, status, JSON.stringify(body))
      return result.providers?.find(row => row.provider === body.provider)
    },
    async request(body) {
      const res = { setHeader() {}, end(text) { this.body = JSON.parse(text) } }
      await handler({ method: body === undefined ? 'GET' : 'POST', on(event, fn) {
        if (event === 'data') fn(Buffer.from(JSON.stringify(body)))
        if (event === 'end') fn()
      } }, res)
      return { status: res.statusCode, ...res.body }
    },
  }
}

function isolate(t) {
  const previous = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'codex-settings-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  return home
}

test('provider preferences survive restart, reject unscoped edits and ignore inactive protocols', async t => {
  const home = isolate(t)
  const app = setup()
  const provider = 'openai'
  const defaults = { provider, enabled: false, transport: 'sse', remoteCompact: false }
  assert.deepEqual((await app.request()).providers[0], defaults)
  assert.equal(app.stream(), 'next', 'new providers are native by default')
  assert.equal((await app.request({ provider, remoteCompact: true })).status, 200)
  assert.equal(app.stream(), 'next', 'saving individual settings must not silently enable Codex')
  await app.save({ provider, enabled: true })
  await app.save({ provider, model: 'custom', settings: { fast: 'ultrafast' } })
  const desired = [
    { ...defaults, enabled: true, remoteCompact: true, modelSettings: { custom: { fast: 'ultrafast' } } },
    { ...defaults, provider: 'relay' },
  ]
  for (const body of [{}, null, [], { fast: true }, { transport: 'auto' }, { provider }, { provider: 5, enabled: true },
    { provider, transport: 'bad' }, { provider, enabled: 1 }, { provider, enabled: null }, { provider, enabled: 'false' },
    { provider, remoteCompact: 'true' }, { provider, remoteCompact: null },
    { provider, fast: 'fast' }, { provider, responsesLite: true }, { provider, responsesLite: 'auto' },
    { provider, model: 'one', fast: 'disabled' }, { provider, settings: { verbosity: 'high' } },
    { provider, resetModel: true }, { provider, model: 'custom', modelPreset: 'standard' },
    { provider, resetModelPresets: true }, { provider, modelSettings: { custom: { fast: 'fast' } } }]) {
    assert.equal((await app.request(body)).status, 400, JSON.stringify(body))
  }
  assert.deepEqual((await setup().request()).providers, desired)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'codex-ws/state.json'))), { providers: [desired[0]] })
  app.profiles.openai.api = 'openai-completions'
  assert.deepEqual((await app.request()).providers, [desired[1]])
  assert.equal((await app.request({ provider, transport: 'sse' })).status, 404)
  assert.equal(app.stream(), 'next')
  delete app.profiles.openai.api
  assert.equal(app.stream(), 'next')
  app.profiles.openai.api = 'openai-responses'
  assert.deepEqual((await app.request()).providers, desired)
  assert.equal(app.stream('anthropic'), 'next')
  await app.save({ provider, enabled: false })
  assert.equal(app.stream(), 'next')
  assert.deepEqual((await setup().request()).providers[0], { ...desired[0], enabled: false })
  await app.save({ provider, enabled: true })
  assert.deepEqual((await setup().request()).providers, desired)
  const cleared = await app.save({ provider, model: 'custom', settings: { fast: 'disabled' } })
  assert.equal(cleared.modelSettings, undefined)
  assert.equal(typeof app.stream()[Symbol.asyncIterator], 'function', 'SSE handles remote compaction without fast mode')
  await app.save({ provider, remoteCompact: false })
  assert.equal(typeof app.stream()[Symbol.asyncIterator], 'function', 'enabled mode also handles plain SSE')
  assert.equal(app.stream('relay'), 'next', 'enabling one provider does not opt in another')
  assert.deepEqual((await setup().request()).providers[0], { ...defaults, enabled: true })
})

test('model options are independent, sparse and limited to the exact provider and ID', async t => {
  isolate(t)
  const model = 'gpt-6.3-astra', alias = 'team/gpt-6.3-astra', provider = 'relay'
  let app = setup()
  app.profiles.relay.models = [{ id: model }, { id: alias }]
  const update = (patch, status) => app.save({ provider, model, ...patch }, status)
  const enableLite = { settings: { responsesLite: true } }
  await update(enableLite, 409)
  await app.save({ provider, enabled: true })
  await app.save({ provider: 'openai', enabled: true })
  await update({ ...enableLite, model: 'not-saved' }, 409)
  for (const patch of [
    { ...enableLite, model: '' }, { ...enableLite, transport: 'auto' }, { ...enableLite, allowVideo: true },
    { ...enableLite, resetModel: true }, { resetModel: false }, { resetModel: true, fast: 'fast' },
    ...[null, {}, [], { enabled: true }, { responsesLite: 'auto' }, { fast: 'turbo' }, { effort: 'persistent' },
      { summary: false }, { verbosity: null }, { fast: 'fast', unknown: 1 }].map(settings => ({ settings })),
  ]) await update(patch, 400)
  const posts = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    posts.push(JSON.parse(init.body))
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { id: 'ok', output: [] } }) + '\n\n')
  })
  const request = async (id = model, channel = provider, options) => {
    const chunks = await Array.fromAsync(app.stream(channel, id, options))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.equal(posts.length, 1)
    const sent = posts.pop()
    assert.equal(sent.stream, true)
    assert.equal(sent.model, id)
    return sent
  }
  const defaults = await request()
  assert.deepEqual(defaults.reasoning, { summary: 'auto' })
  assert.equal(defaults.text, undefined)
  assert.equal(defaults.service_tier, undefined)
  assert.equal(defaults.parallel_tool_calls, true)
  await update(enableLite)
  assert.deepEqual((await request()).reasoning, { summary: 'auto', context: 'all_turns' })
  assert.deepEqual((await request(alias)).reasoning, defaults.reasoning)
  await update({ settings: { effort: 'low', summary: 'none' } })
  await update({ settings: { fast: 'ultrafast', verbosity: 'high' } })
  const row = await update({ model: alias, settings: { summary: 'concise', fast: 'fast' } })
  assert.deepEqual(row.modelSettings, {
    [model]: { responsesLite: true, effort: 'low', summary: 'none', fast: 'ultrafast', verbosity: 'high' },
    [alias]: { summary: 'concise', fast: 'fast' },
  })
  app = setup()
  const restored = await request()
  assert.deepEqual(restored.reasoning, { effort: 'low', context: 'all_turns' })
  assert.equal(restored.text.verbosity, 'high')
  assert.equal(restored.service_tier, 'ultrafast')
  assert.equal((await request(model, provider, { reasoningEffort: 'high' })).reasoning.effort, 'high')
  const other = await request(model, 'openai')
  assert.deepEqual(other.reasoning, defaults.reasoning)
  assert.equal(other.service_tier, undefined)
  assert.equal(other.text, undefined)
  const aliasBody = await request(alias)
  assert.deepEqual(aliasBody.reasoning, { summary: 'concise' })
  assert.equal(aliasBody.service_tier, 'priority')
  const changed = await update({ settings: { responsesLite: false, effort: 'default', verbosity: 'default' } })
  assert.deepEqual(changed.modelSettings[model], { summary: 'none', fast: 'ultrafast' })
  const standard = await request()
  assert.equal(standard.reasoning, undefined)
  assert.equal(standard.text, undefined)
  assert.equal(standard.service_tier, 'ultrafast')
  assert.deepEqual((await request(alias)).reasoning, aliasBody.reasoning)
})

test('provider and model resets have distinct scopes and model reset revokes only its own permissions', async t => {
  isolate(t)
  const app = setup(), provider = 'relay', model = 'team/a', other = 'team/b'
  const update = patch => app.save({ provider, ...patch })
  await update({ enabled: true, transport: 'auto', remoteCompact: true })
  for (const id of [model, other]) {
    await update({ model: id, settings: { verbosity: 'medium' } })
    await update({ model: id, allowVideo: true })
    await update({ model: id, allowPersistent: true })
  }
  const reset = await update({ transport: 'sse', remoteCompact: false, steering: false, cacheTtl: 'default',
    postTurnCompactPercent: 0, asyncCompact: false, asyncCompactPercent: 65 })
  assert.equal(reset.enabled, true)
  assert.deepEqual(reset.modelSettings, { [model]: { verbosity: 'medium' }, [other]: { verbosity: 'medium' } })
  assert.deepEqual(reset.videoModels, { [model]: true, [other]: true })
  assert.deepEqual(reset.persistentModels, [model, other])
  await update({ cacheTtl: '12h' })
  const one = await update({ model, resetModel: true })
  assert.equal(one.cacheTtl, '12h')
  assert.deepEqual(one.modelSettings, { [other]: { verbosity: 'medium' } })
  assert.deepEqual(one.videoModels, { [other]: true })
  assert.deepEqual(one.persistentModels, [other])
  await app.save({ provider, model, sessionId: 'a', persistent: true }, 409)
  await update({ model: other, resetModel: true })
  assert.deepEqual((await setup().request()).providers.find(row => row.provider === provider), {
    provider, enabled: true, transport: 'sse', remoteCompact: false, cacheTtl: '12h',
  })
})

test('reasoning choices come from the exact model declaration, not its name or a different provider', async t => {
  const home = isolate(t)
  const app = setup(), provider = 'relay'
  app.profiles.relay.models = [
    { id: 'mapped', reasoningEfforts: { low: 'low', high: 'custom' } },
    { id: 'text', reasoningEfforts: false }, { id: 'plain' },
  ]
  const row = await app.save({ provider, enabled: true })
  assert.deepEqual(modelEfforts(row, 'mapped'), ['low', 'high'])
  assert.deepEqual(modelEfforts(row, 'text'), [])
  assert.deepEqual(modelEfforts(row, 'plain'), EFFORTS)
  assert.deepEqual(modelEfforts((await app.request()).providers[0], 'mapped'), EFFORTS)
  await app.save({ provider, model: 'mapped', settings: { effort: 'high' } })
  await app.save({ provider, model: 'plain', settings: { effort: 'medium' } })
  for (const model of ['mapped', 'text']) {
    await app.save({ provider, model, settings: { effort: 'medium', fast: 'fast' } }, 400)
  }
  const saved = JSON.parse(readFileSync(join(home, 'codex-ws/state.json'))).providers[0]
  assert.equal(saved.modelEfforts, undefined, 'derived options are never persisted')
  assert.deepEqual(saved.modelSettings, { mapped: { effort: 'high' }, plain: { effort: 'medium' } })
})

test('model choices respect explicit call overrides and declared protocol capabilities', () => {
  const build = (settings = {}, profile = {}, overrides = {}) => buildCreateBody(
    { ...MODEL_DEFAULTS, baseURL: 'https://api.openai.com/v1', ...settings },
    { model: 'alias', temperature: 0.5, maxTokens: 200, ...overrides }, { profile, transport: 'sse' }).body
  const defaults = build()
  assert.equal(defaults.service_tier, undefined)
  assert.equal(defaults.text, undefined)
  assert.equal(defaults.temperature, undefined)
  assert.equal(defaults.max_output_tokens, undefined)
  assert.deepEqual(defaults.reasoning, { summary: 'auto' })
  assert.deepEqual(defaults.stream_options, { reasoning_summary_delivery: 'sequential_cutoff' })
  const profile = { reasoning: 'medium', models: [{ id: 'alias', reasoningEfforts: { low: 'light', medium: 'medium', high: 'strong' } }] }
  assert.equal(build({}, profile).reasoning.effort, 'medium')
  const settings = { effort: 'low', verbosity: 'high', summary: 'detailed', fast: 'ultrafast' }
  const custom = build(settings, profile)
  assert.deepEqual(custom.reasoning, { effort: 'light', summary: 'detailed' })
  assert.equal(custom.service_tier, 'ultrafast')
  assert.equal(custom.text.verbosity, 'high')
  assert.equal(build({ fast: 'fast' }).service_tier, 'priority', 'explicit acceleration does not require an effort')
  const configured = build(settings, { ...profile, compat: { supportsMaxOutputTokens: true, supportsTemperature: true,
    supportsVerbosity: false, supportsReasoningSummary: false, serviceTiers: ['priority'] } }, { reasoningEffort: 'high' })
  assert.equal(configured.temperature, 0.5)
  assert.equal(configured.max_output_tokens, 200)
  assert.equal(configured.text, undefined)
  assert.equal(configured.service_tier, undefined)
  assert.equal(configured.stream_options, undefined)
  assert.deepEqual(configured.reasoning, { effort: 'strong' })
  assert.equal(build({ summary: 'none', effort: 'default' }).reasoning, undefined)
  assert.equal(build({ effort: 'ultra' }).reasoning.effort, 'ultra')
})

test('explicit per-provider transport survives the third-party defaults', async t => {
  const dir = join(isolate(t), 'codex-ws')
  mkdirSync(dir)
  const row = { provider: 'relay', transport: 'websocket' }
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ providers: [row] }))
  const app = setup(['relay'])
  assert.deepEqual((await app.request()).providers, [{ ...row, enabled: false, remoteCompact: false }])
  assert.equal(app.stream('relay'), 'next')
  assert.deepEqual((await app.request({ provider: 'relay', enabled: true })).providers, [{ ...row, enabled: true, remoteCompact: false }])
})

test('failed disk write keeps the previous provider settings', async t => {
  writeFileSync(join(isolate(t), 'codex-ws'), 'not a directory')
  const app = setup()
  const initial = await app.request()
  assert.equal((await app.request({ provider: 'relay', enabled: true })).status, 500)
  assert.deepEqual(await app.request(), initial)
})

test('each speed has a distinct wire payload and continuation fingerprint on all transports', () => {
  for (const transport of ['websocket', 'auto', 'sse']) {
    const build = fast => buildCreateBody({ ...MODEL_DEFAULTS, fast }, { model: 'test' }, { transport }).body
    const bodies = ['disabled', 'fast', 'ultrafast'].map(build)
    assert.equal(Object.hasOwn(bodies[0], 'service_tier'), false)
    assert.deepEqual(bodies.map(body => body.service_tier), [undefined, 'priority', 'ultrafast'])
    assert.equal(new Set(bodies.map(configFingerprint)).size, 3)
  }
})

test('Lite negotiation is forgotten only when Lite changes for that provider and model', async t => {
  isolate(t)
  const app = setup(), provider = 'openai', attempts = []
  const setLite = (model, responsesLite, channel = provider) => app.save({ provider: channel, model, settings: { responsesLite } })
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const lite = !!init.headers['x-openai-internal-codex-responses-lite']
    attempts.push(lite)
    if (lite) return Response.json({ error: { message: 'Unknown parameter: reasoning.context' } }, { status: 400 })
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { id: 'ok', output: [] } }) + '\n\n')
  })
  const verify = async (model, expected, channel = provider) => {
    const chunks = await Array.fromAsync(app.stream(channel, model))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.deepEqual(attempts.splice(0), expected)
  }
  for (const channel of [provider, 'relay']) {
    await app.save({ provider: channel, enabled: true })
    await setLite('a', true, channel)
    await verify('a', [true, false], channel)
  }
  await setLite('b', true)
  await verify('b', [true, false])
  await app.save({ provider, model: 'b', allowVideo: true })
  await app.save({ provider, model: 'a', settings: { fast: 'fast' } })
  await verify('a', [false])
  await setLite('a', false)
  await verify('a', [false])
  await setLite('a', true)
  await verify('a', [true, false])
  await verify('b', [false])
  await verify('a', [false], 'relay')
})
