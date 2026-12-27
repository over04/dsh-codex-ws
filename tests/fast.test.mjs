import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../lib/index.js'
import { buildCreateBody } from '../src/features/responses.ts'
import { configFingerprint } from '../src/features/continuation.ts'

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
    stream: (provider = 'openai', model = 'test') => listener({ provider, model, messages: [], tools: [] }, () => 'next'),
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

test('provider preferences survive restart, reject unscoped edits and ignore inactive protocols', async () => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-fast-'))
  const app = setup()
  const provider = 'openai'
  assert.deepEqual((await app.request()).providers[0], { provider, enabled: false, transport: 'sse', fast: 'disabled', remoteCompact: false, responsesLite: 'auto' })
  assert.equal(app.stream(), 'next', 'new providers are native by default')
  await app.request({ provider, fast: 'ultrafast' })
  await app.request({ provider, transport: 'sse' })
  assert.equal((await app.request({ provider, remoteCompact: true })).status, 200)
  assert.equal(app.stream(), 'next', 'saving individual settings must not silently enable Codex')
  assert.equal((await app.request({ provider, enabled: true })).status, 200)
  const desired = [
    { provider, enabled: true, transport: 'sse', fast: 'ultrafast', remoteCompact: true, responsesLite: 'auto' },
    { provider: 'relay', enabled: false, transport: 'sse', fast: 'disabled', remoteCompact: false, responsesLite: 'auto' },
  ]
  for (const body of [{}, null, [], { fast: true }, { transport: 'auto' }, { provider }, { provider, fast: true },
    { provider, fast: null }, { provider, fast: 'turbo', transport: 'auto' }, { provider, fast: 'fast', transport: 'bad' },
    { provider, enabled: 1 }, { provider, enabled: null }, { provider, enabled: 'false' },
    { provider, remoteCompact: 'true' }, { provider, remoteCompact: null },
    { provider, responsesLite: 'true' }, { provider, responsesLite: null },
    { provider, model: 'one', fast: 'disabled' }, { provider: 5, fast: 'fast' }]) {
    assert.equal((await app.request(body)).status, 400)
  }
  assert.deepEqual((await setup().request()).providers, desired)
  assert.deepEqual(JSON.parse(readFileSync(join(process.env.DSH_HOME, 'codex-ws/state.json'))), { providers: [desired[0]] })
  app.profiles.openai.api = 'openai-completions'
  assert.deepEqual((await app.request()).providers, [desired[1]])
  assert.equal((await app.request({ provider, fast: 'fast' })).status, 404)
  assert.equal(app.stream(), 'next')
  delete app.profiles.openai.api
  assert.equal(app.stream(), 'next')
  app.profiles.openai.api = 'openai-responses'
  assert.deepEqual((await app.request()).providers, desired)
  assert.equal(app.stream('anthropic'), 'next')
  const originalFetch = globalThis.fetch
  const captured = []
  try {
    globalThis.fetch = async (_, init) => {
      captured.push(JSON.parse(init.body))
      return new Response('data: {"type":"response.completed","response":{"id":"test","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}]}}\n\n')
    }
    for (const model of ['custom', 'a/b']) {
      const chunks = await Array.fromAsync(app.stream(provider, model))
      assert.ok(chunks.some(c => c.type === 'finish' && c.reason.kind === 'stop'), JSON.stringify(chunks))
    }
    assert.deepEqual(captured.map(b => [b.model, b.service_tier, b.stream]), [
      ['custom', 'ultrafast', true], ['a/b', 'ultrafast', true],
    ])
  } finally { globalThis.fetch = originalFetch }
  await app.request({ provider, enabled: false })
  assert.equal(app.stream(), 'next')
  assert.deepEqual((await setup().request()).providers[0], { ...desired[0], enabled: false })
  await app.request({ provider, enabled: true })
  assert.deepEqual((await setup().request()).providers, desired)
  await app.request({ provider, fast: 'disabled' })
  assert.equal(typeof app.stream()[Symbol.asyncIterator], 'function', 'SSE handles remote compaction without fast mode')
  await app.request({ provider, remoteCompact: false, responsesLite: false })
  assert.equal(typeof app.stream()[Symbol.asyncIterator], 'function', 'enabled mode also handles plain SSE')
  assert.equal(app.stream('relay'), 'next', 'enabling one provider does not opt in another')
  assert.equal((await setup().request()).providers[0].fast, 'disabled')
  assert.equal((await setup().request()).providers[0].remoteCompact, false, 'explicit remoteCompact opt-out persists')
  assert.equal((await setup().request()).providers[0].responsesLite, false, 'explicit responsesLite opt-out persists')
})

test('model presets never follow names and survive reload only on the selected route', async t => {
  const oldHome = process.env.DSH_HOME
  const home = mkdtempSync(join(tmpdir(), 'codex-presets-'))
  process.env.DSH_HOME = home
  t.after(() => {
    if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome
    rmSync(home, { recursive: true, force: true })
  })
  const model = 'gpt-6.3-astra', alias = 'team/custom', provider = 'relay'
  let app = setup()
  app.profiles.relay.models = [{ id: model }, { id: alias }]
  const update = async (patch, status = 200) => assert.equal((await app.request({ provider, ...patch })).status, status)
  const select = { model, modelPreset: 'lite-low' }
  await update(select, 409)
  await update({ enabled: true })
  await update({ provider: 'openai', enabled: true })
  await update({ ...select, model: 'not-saved' }, 409)
  await update({ ...select, modelPreset: 'unknown' }, 400)
  await update({ ...select, fast: 'fast' }, 400)
  await update({ modelPresets: { [model]: 'standard' } }, 400)
  const posts = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    posts.push(JSON.parse(init.body))
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { id: 'ok', output: [] } }) + '\n\n')
  })
  const request = async (id = model, channel = provider) => {
    const chunks = await Array.fromAsync(app.stream(channel, id))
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
  assert.equal(defaults.parallel_tool_calls, true)
  assert.deepEqual((await request(alias)).reasoning, defaults.reasoning)
  await update(select)
  await update({ model: alias, modelPreset: 'standard' })
  app = setup()
  assert.deepEqual((await request()).reasoning, { effort: 'low', context: 'all_turns' })
  assert.deepEqual((await request(model, 'openai')).reasoning, defaults.reasoning)
  assert.deepEqual((await request(alias)).reasoning, { effort: 'medium' })
  await update({ responsesLite: false })
  assert.deepEqual((await request()).reasoning, { effort: 'low' })
  await update({ responsesLite: true })
  assert.deepEqual((await request(alias)).reasoning, { effort: 'medium', context: 'all_turns' })
  await update({ responsesLite: 'auto' })
  await update({ model, modelPreset: 'third-party' })
  assert.deepEqual((await request()).reasoning, defaults.reasoning)
  assert.deepEqual((await request(alias)).reasoning, { effort: 'medium' })
  await update({ resetModelPresets: true })
  assert.deepEqual((await request(alias)).reasoning, defaults.reasoning)
  assert.equal((await setup().request()).providers.find(p => p.provider === provider).modelPresets, undefined)
})

test('explicit model capabilities determine effort, summary, verbosity, service tier and output controls', () => {
  const build = (modelPreset, profile = {}, overrides = {}) => buildCreateBody(
    { modelPreset, fast: 'fast', baseURL: 'https://api.openai.com/v1' },
    { model: 'alias', temperature: 0.5, maxTokens: 200, ...overrides }, { profile, transport: 'sse' }).body
  for (const [preset, effort, verbosity, priority] of [
    ['standard', 'medium', 'low', true], ['lite-low', 'low', 'low', true], ['lite-medium', 'medium', 'low', true],
    ['lite-low-basic', 'low', 'low', false], ['lite-detailed', 'medium', 'high', false],
  ]) {
    const body = build(preset)
    assert.deepEqual(body.reasoning, { effort, ...(preset !== 'standard' ? { context: 'all_turns' } : {}) })
    assert.equal(body.text.verbosity, verbosity)
    assert.equal(body.service_tier, priority ? 'priority' : undefined)
    assert.equal(body.stream_options, undefined)
    assert.equal(body.temperature, undefined)
    assert.equal(body.max_output_tokens, undefined)
  }
  const unknown = build('third-party')
  assert.equal(unknown.service_tier, undefined)
  assert.deepEqual(unknown.stream_options, { reasoning_summary_delivery: 'sequential_cutoff' })
  const configured = build('standard', { compat: { supportsMaxOutputTokens: true, supportsTemperature: true, supportsVerbosity: false },
    models: [{ id: 'alias', reasoningEfforts: { high: 'low' } }] }, { reasoningEffort: 'high' })
  assert.equal(configured.temperature, 0.5)
  assert.equal(configured.max_output_tokens, 200)
  assert.equal(configured.text, undefined)
  assert.deepEqual(configured.reasoning, { effort: 'low' })
})

test('explicit per-provider transport survives the third-party defaults', async () => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-legacy-'))
  const dir = join(process.env.DSH_HOME, 'codex-ws')
  mkdirSync(dir)
  const row = { provider: 'relay', transport: 'websocket', fast: 'fast' }
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ providers: [row] }))
  const app = setup(['relay'])
  assert.deepEqual((await app.request()).providers, [{ ...row, enabled: false, remoteCompact: false, responsesLite: 'auto' }])
  assert.equal(app.stream('relay'), 'next')
  assert.deepEqual((await app.request({ provider: 'relay', enabled: true })).providers, [{ ...row, enabled: true, remoteCompact: false, responsesLite: 'auto' }])
})

test('legacy global boolean is migrated once, never applied to a later provider', async () => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-migrate-'))
  const dir = join(process.env.DSH_HOME, 'codex-ws')
  mkdirSync(dir)
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ transport: 'auto', fast: true }))
  assert.deepEqual((await setup(['relay']).request()).providers, [{ provider: 'relay', enabled: false, transport: 'auto', fast: 'fast', remoteCompact: false, responsesLite: 'auto' }])
  assert.deepEqual((await setup().request()).providers, [
    { provider: 'openai', enabled: false, transport: 'sse', fast: 'disabled', remoteCompact: false, responsesLite: 'auto' },
    { provider: 'relay', enabled: false, transport: 'auto', fast: 'fast', remoteCompact: false, responsesLite: 'auto' },
  ])
})

test('failed disk write keeps the previous provider settings', async () => {
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-save-'))
  writeFileSync(join(process.env.DSH_HOME, 'codex-ws'), 'not a directory')
  const app = setup()
  const initial = await app.request()
  assert.equal((await app.request({ provider: 'relay', fast: 'ultrafast' })).status, 500)
  assert.deepEqual(await app.request(), initial)
})

test('each speed has a distinct wire payload and continuation fingerprint on all transports', () => {
  for (const transport of ['websocket', 'auto', 'sse']) {
    const build = fast => buildCreateBody({ verbosity: '', fast }, { model: 'test' }, { transport }).body
    const bodies = ['disabled', 'fast', 'ultrafast'].map(build)
    assert.equal(Object.hasOwn(bodies[0], 'service_tier'), false)
    assert.deepEqual(bodies.map(body => body.service_tier), [undefined, 'priority', 'ultrafast'])
    assert.equal(new Set(bodies.map(configFingerprint)).size, 3)
  }
})

test('Lite negotiation survives unrelated edits and resets when Lite is toggled', async t => {
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-lite-'))
  t.after(() => { if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home })
  const app = setup(), provider = 'openai', attempts = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    const lite = !!init.headers['x-openai-internal-codex-responses-lite']
    attempts.push(lite)
    if (lite) return Response.json({ error: { message: 'Unknown parameter: reasoning.context' } }, { status: 400 })
    return new Response('data: ' + JSON.stringify({ type: 'response.completed', response: { id: 'ok', output: [] } }) + '\n\n')
  })
  const verify = async (patch, expected) => {
    assert.equal((await app.request({ provider, ...patch })).status, 200)
    const chunks = await Array.fromAsync(app.stream(provider, 'a'))
    assert.equal(chunks.at(-1).reason.kind, 'stop')
    assert.deepEqual(attempts.splice(0), expected)
  }
  await verify({ enabled: true, transport: 'sse', responsesLite: true }, [true, false])
  await verify({ model: 'b', allowVideo: true }, [false])
  await verify({ fast: 'fast' }, [false])
  await verify({ responsesLite: false }, [false])
  await verify({ responsesLite: true }, [true, false])
})
