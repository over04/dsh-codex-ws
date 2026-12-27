import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { eligibleProviderRoutes } from '../src/host/providers.ts'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-providers-'))

const entry = (provider) => ({
  provider,
  settingsNs: 'llm-pi-ai',
  settingsPath: ['providers', provider],
  declared: true,
  defaultBaseURL: `https://${provider}.invalid/v1`,
  nativeAuth: { env: [`${provider.toUpperCase()}_KEY`], oauth: false },
})
const entries = ['openai', 'alpha', 'beta', 'completions', 'anthropic', 'openai-codex', 'custom-auth', 'ambient-only'].map(entry)
const profiles = {
  openai: { api: 'openai-responses', baseURL: 'https://openai.example/v1', apiKeyEnv: 'OPENAI_TEST_KEY' },
  alpha: { baseURL: 'https://alpha.example/v1', apiKeyEnv: 'ALPHA_KEY', api: 'openai-responses' },
  beta: { baseURL: 'https://beta.example/v1/', apiKeyEnv: 'BETA_KEY', api: 'openai-responses' },
  completions: { baseURL: 'https://completions.example/v1', apiKeyEnv: 'COMPLETIONS_KEY', api: 'openai-completions' },
  anthropic: { baseURL: 'https://anthropic.example', apiKeyEnv: 'ANTHROPIC_KEY', api: 'anthropic-messages' },
  'openai-codex': { baseURL: 'https://codex.example', apiKeyEnv: 'CODEX_KEY', api: 'openai-responses' },
  'custom-auth': { baseURL: 'https://custom.example/v1', apiKeyEnv: 'CUSTOM_KEY', api: 'openai-responses', headers: { authorization: 'custom' } },
  'ambient-only': { baseURL: 'https://ambient.example/v1', api: 'openai-responses' },
}
entries.find(({ provider }) => provider === 'openai-codex').nativeAuth = { env: [], oauth: true }
const registered = entries.map(({ provider }) => ({ id: provider }))
const routes = eligibleProviderRoutes(entries, registered, (item) => profiles[item.provider])
assert.deepEqual(routes.map(({ provider }) => provider), ['openai', 'alpha', 'beta'])
const standalone = { ...entry('beta'), settingsNs: 'my-provider-row', settingsPath: [] }
assert.equal(eligibleProviderRoutes([standalone], registered, () => profiles.beta)[0].provider, 'beta')
const overridden = eligibleProviderRoutes(entries, registered, item => profiles[item.provider], true)
assert.deepEqual(overridden.map(({ provider }) => provider), ['openai', 'alpha', 'beta', 'ambient-only'])
assert.equal(eligibleProviderRoutes(entries, registered.filter(({ id }) => id !== 'alpha'), (item) => profiles[item.provider]).some(({ provider }) => provider === 'alpha'), false)

const credentials = {
  OPENAI_TEST_KEY: 'openai-secret',
  ALPHA_KEY: 'alpha-secret',
  BETA_KEY: 'beta-secret',
  COMPLETIONS_KEY: 'completions-test-key',
}
const resolvedRefs = []
let listener
let handler
apply({
  on: (name, fn) => { if (name === 'llm/stream') listener = fn },
  effect: (fn) => fn(),
  webServer: { register: (route) => { handler = route.handler } },
  llm: {
    listProviders: () => registered,
    listConfigurableProviders: () => entries,
  },
  settings: { describe: (options) => {
    assert.equal(options.redactSecrets, true)
    return [{ ns: 'llm-pi-ai', value: { providers: profiles } }]
  } },
  get: (name) => name === 'credentials' ? {
    resolve: async (ref) => {
      resolvedRefs.push(ref)
      return credentials[ref] === undefined ? undefined : { value: credentials[ref] }
    },
  } : undefined,
}, { transport: 'sse' })

const state = async (method, body) => {
  let payload
  await handler({
    method,
    on(event, callback) {
      if (event === 'data') callback(Buffer.from(JSON.stringify(body)))
      if (event === 'end') callback()
    },
  }, { setHeader() {}, end(text) { payload = JSON.parse(text) } })
  return payload
}
const models = { openai: 'gpt-5.4', alpha: 'glm-5.3', beta: 'custom/team-model' }
const stateResponse = await state('GET')
assert.deepEqual(stateResponse.providers, Object.keys(models).map(provider => ({
  provider, enabled: false, transport: 'sse', remoteCompact: false,
})))
for (const { provider } of stateResponse.providers) {
  const model = models[provider]
  assert.equal(listener({ provider, model, messages: [] }, () => 'native'), 'native')
  await state('POST', { provider, enabled: true })
  const response = await state('POST', { provider, model, settings: { fast: 'fast' } })
  assert.deepEqual(response.providers.find(row => row.provider === provider).modelSettings, { [model]: { fast: 'fast' } })
}
assert.deepEqual(resolvedRefs, [], 'opening settings must not resolve credentials')
assert.equal(listener({ provider: 'completions', model: 'gpt-6', messages: [] }, () => 'native'), 'native')
assert.equal(JSON.stringify(stateResponse).includes('secret'), false, 'public state never serializes credentials')
assert.equal(listener({ provider: 'anthropic', model: 'gpt-6', messages: [] }, () => 'native'), 'native')
assert.equal(listener({ provider: 'openai-codex', model: 'gpt-6', messages: [] }, () => 'native'), 'native')
assert.equal(listener({ provider: 'custom-auth', model: 'gpt-6', messages: [] }, () => 'native'), 'native')
assert.equal(listener({ provider: 'ambient-only', model: 'gpt-6', messages: [] }, () => 'native'), 'native')

const originalFetch = globalThis.fetch
const requests = []
try {
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    requests.push({ url, authorization: init.headers.authorization, body })
    const events = [
      { type: 'response.output_item.added', item: { id: 'message-1', type: 'message' } },
      { type: 'response.content_part.added', item_id: 'message-1', content_index: 0, part: { type: 'output_text' } },
      { type: 'response.output_text.delta', item_id: 'message-1', content_index: 0, delta: 'ok' },
      { type: 'response.content_part.done', item_id: 'message-1', content_index: 0, part: { type: 'output_text', text: 'ok' } },
      { type: 'response.completed', response: { id: body.model, model: body.model, output: [] } },
    ]
    return new Response(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  for (const provider of ['alpha', 'beta', 'openai']) {
    const model = models[provider]
    const chunks = []
    for await (const chunk of listener({ provider, model, messages: [], tools: [], sessionId: `${provider}-session` }, () => 'native')) chunks.push(chunk)
    assert.ok(chunks.some((chunk) => chunk.type === 'finish' && chunk.reason.kind === 'stop'))
    assert.equal(requests.at(-1).body.service_tier, 'priority', 'Fast applies to eligible requests regardless of model ID')
  }
} finally {
  globalThis.fetch = originalFetch
}
assert.deepEqual(requests.map(({ url }) => url), [
  'https://alpha.example/v1/responses',
  'https://beta.example/v1/responses',
  'https://openai.example/v1/responses',
])
assert.deepEqual(requests.map(({ authorization }) => authorization), ['Bearer alpha-secret', 'Bearer beta-secret', 'Bearer openai-secret'])
assert.deepEqual(requests.map(({ body }) => body.model), ['glm-5.3', 'custom/team-model', 'gpt-5.4'])
assert.ok(resolvedRefs.includes('ALPHA_KEY') && resolvedRefs.includes('BETA_KEY') && resolvedRefs.includes('OPENAI_TEST_KEY'))

await state('POST', { provider: 'alpha', transport: 'websocket' })
const wsStream = listener({ provider: 'alpha', model: 'o3', messages: [] }, () => 'native')
assert.equal(typeof wsStream[Symbol.asyncIterator], 'function', 'WS handles a non-GPT model on a compatible channel')
await state('POST', { provider: 'alpha', transport: 'sse' })
assert.equal(typeof listener({ provider: 'alpha', model: 'o3', messages: [] }, () => 'native')[Symbol.asyncIterator], 'function')
await state('POST', { provider: 'alpha', enabled: false })
assert.equal(listener({ provider: 'alpha', model: 'o3', messages: [] }, () => 'native'), 'native', 'off restores the native adapter')
const restored = await state('POST', { provider: 'alpha', enabled: true })
assert.equal(restored.providers.find(row => row.provider === 'alpha').modelSettings[models.alpha].fast, 'fast')

const overrideRequests = []
let overrideListener
let overrideResolution = false
apply({
  on: (_, fn) => { overrideListener = fn },
  effect: (fn) => fn(),
  webServer: { register() {} },
  llm: { listProviders: () => registered, listConfigurableProviders: () => entries },
  settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: profiles } }] },
  get: (name) => name === 'credentials' ? { resolve: async () => { overrideResolution = true; return undefined } } : undefined,
}, { transport: 'sse', baseURL: 'https://override.example/v1', apiKey: 'override-secret' })
const originalOverrideFetch = globalThis.fetch
try {
  globalThis.fetch = async (url, init) => {
    overrideRequests.push({ url, authorization: init.headers.authorization })
    return new Response('data: {"type":"response.completed","response":{"id":"override","output":[]}}\n\n')
  }
  const stream = overrideListener({ provider: 'alpha', model: 'gpt-6', messages: [] }, () => 'native')
  for await (const _chunk of stream) { /* consume the complete-pair override stream */ }
} finally {
  globalThis.fetch = originalOverrideFetch
}
assert.deepEqual(overrideRequests, [{ url: 'https://override.example/v1/responses', authorization: 'Bearer override-secret' }])
assert.equal(overrideResolution, false, 'explicit overrides never read inherited provider credentials')

let missingKeyListener
apply({
  on: (_, fn) => { missingKeyListener = fn },
  effect: (fn) => fn(),
  webServer: { register() {} },
  llm: { listProviders: () => registered, listConfigurableProviders: () => entries },
  settings: { describe: () => [{ ns: 'llm-pi-ai', value: { providers: profiles } }] },
  get: (name) => name === 'credentials' ? { resolve: async () => undefined } : undefined,
}, { transport: 'websocket' })
const missingKeyChunks = []
for await (const chunk of missingKeyListener({ provider: 'beta', model: 'gpt-6', messages: [] }, () => 'native')) missingKeyChunks.push(chunk)
assert.equal(missingKeyChunks[0]?.reason?.failure?.code, 'INVALID_CONFIGURATION')
assert.match(missingKeyChunks[0]?.reason?.failure?.message, /provider "beta"/)
assert.doesNotMatch(missingKeyChunks[0]?.reason?.failure?.message, /openai-secret/, 'a third-party route never falls back to OpenAI credentials')

// Provider selection and credential lookup use the exact DSH route even if an
// ambient variable of the same name exists in the process environment.
const previousAmbient = process.env.BETA_KEY
process.env.BETA_KEY = 'unrelated-fake-test-key'
try {
  const original = globalThis.fetch
  let sends = 0
  globalThis.fetch = async () => { sends++; throw Error('unexpected dispatch') }
  try {
    const result = await Array.fromAsync(missingKeyListener({ provider: 'beta', model: 'custom', messages: [] }, () => 'native'))
    assert.equal(result[0].reason.failure.code, 'INVALID_CONFIGURATION')
    assert.equal(sends, 0)
  } finally { globalThis.fetch = original }
} finally {
  if (previousAmbient === undefined) delete process.env.BETA_KEY
  else process.env.BETA_KEY = previousAmbient
}

profiles.openai.api = 'openai-completions'
assert.equal(listener({ provider: 'openai', model: 'test', messages: [] }, () => 'native'), 'native')
delete profiles.openai.api
assert.equal(listener({ provider: 'openai', model: 'test', messages: [] }, () => 'native'), 'native')
profiles.openai.api = 'openai-responses'
profiles.openai.headers = { 'x-route': 'configured-by-provider' }
assert.equal(listener({ provider: 'openai', model: 'test', messages: [] }, () => 'native'), 'native')
delete profiles.openai.headers

console.log('providers.mjs: all assertions passed')
