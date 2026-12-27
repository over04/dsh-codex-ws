/**
 * Offline interception test: drive the plugin's `llm/stream` listener and the
 * /codex-ws/state HTTP handler against a fake cordis context — no network, no
 * real adapter. Asserts the routing contract after the channel-less refactor:
 * non-openai providers and SSE mode pass through to next(); WS mode takes over
 * with an async chunk stream; the toggle persists; publicState exposes the new
 * shape. Run: node tests/intercept.test.mjs
 */
import assert from 'node:assert'
import { apply } from '../lib/index.js'
import { createRuntime } from '../src/host/runtime.ts'

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'codex-intercept-'))
const listeners = new Map()
const registrations = []
/**
 * Host-service fakes for the inherited-resolution path: the configurable-provider
 * directory, the (redacted) settings namespace it points at, and the credentials
 * service its apiKeyEnv reference resolves through — mirroring how llm-pi-ai
 * itself resolves the openai route.
 */
const inheritedProfile = { providers: { openai: { api: 'openai-responses', baseURL: 'https://inherited.example/v1', apiKeyEnv: 'DSH_OPENAI_KEY' } } }
const credentialsService = { resolve: async (ref) => (ref === 'DSH_OPENAI_KEY' ? { value: 'inherited-secret' } : undefined) }
/**
 * A context shaped like the real Host's: services live behind ctx.get(name)
 * (the Cordis reflect accessor), never as plain properties — undeclared
 * property access would throw on the context proxy. `services` maps service
 * names to implementations; ambientEnv seeds process.env for the launch-env
 * fallback case.
 */
const makeCtx = (services = {}, overrides = {}) => ({
  on: (name, listener) => {
    listeners.set(name, listener)
    return () => listeners.delete(name)
  },
  effect: (fn) => fn(),
  webServer: { register: (entry) => registrations.push(entry) },
  get: (name) => services[name],
  llm: {
    listProviders: () => [{ id: 'deepseek-official' }, { id: 'openai', name: 'OpenAI' }],
    listConfigurableProviders: () => [{ provider: 'openai', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], defaultBaseURL: 'https://api.openai.com/v1' }],
    fileReadPath: (attachment) => `/resolved/${String(attachment?.attachmentId ?? 'x').slice(7, 15)}`,
  },
  settings: { describe: () => [{ ns: 'llm-pi-ai', value: inheritedProfile }] },
  connection: null,
  ...overrides,
})

const fakeCtx = makeCtx({ credentials: credentialsService })

apply(fakeCtx, {})

const streamListener = listeners.get('llm/stream')
assert.ok(streamListener, 'llm/stream listener registered')

let nextCalls = 0
const nextMarker = Symbol('next')
const next = () => {
  nextCalls += 1
  return nextMarker
}


// --- non-openai providers always pass through -----------------------------------------------
for (const provider of ['deepseek-official', 'zai-coding-cn', 'anthropic', 'openai-codex']) {
  nextCalls = 0
  const result = streamListener({ provider, model: 'm', messages: [] }, next)
  assert.equal(result, nextMarker, `${provider} passes through`)
  assert.equal(nextCalls, 1)
}

// --- state endpoint shape & toggle ------------------------------------------------------------
const registration = registrations.find((entry) => entry.path === '/codex-ws/state')
assert.ok(registration, 'state route registered')

const jsonOf = (handlerResult) => {
  assert.ok(handlerResult.payload, 'handler returned json')
  return JSON.parse(handlerResult.payload)
}

const mockRes = () => {
  const res = { headers: {}, statusCode: 0, setHeader(k, v) { this.headers[k] = v }, end(body) { this.payload = body ?? '' } }
  return res
}

const get = async () => {
  const res = mockRes()
  await registration.handler({ method: 'GET' }, res)
  return { status: res.statusCode, body: jsonOf(res) }
}

const post = async (transport, enabled, extra = {}) => {
  const res = mockRes()
  const req = {
    method: 'POST',
    on(event, cb) {
      if (event === 'data') cb(Buffer.from(JSON.stringify({ provider: 'openai', transport, enabled, ...extra })))
      if (event === 'end') cb()
    },
  }
  await registration.handler(req, res)
  return { status: res.statusCode, body: jsonOf(res) }
}

const state = await get()
assert.equal(state.status, 200)
assert.deepEqual(state.body, { providers: [{ provider: 'openai', enabled: false, transport: 'sse', fast: 'disabled', remoteCompact: false, responsesLite: 'auto' }] })
assert.equal(streamListener({ provider: 'openai', model: 'gpt-test', messages: [] }, next), nextMarker)
assert.equal((await post('auto', true)).body.providers[0].enabled, true)

assert.equal((await post('auto', true, { cacheTtl: '24h' })).status, 400)
assert.equal((await post('auto', true, { cacheTtl: '12h' })).body.providers[0].cacheTtl, '12h')
assert.equal((await get()).body.providers[0].cacheTtl, '12h')
inheritedProfile.providers.openai.cacheRetention = 'none'
assert.equal((await get()).body.providers[0].cacheDisabled, true)
assert.equal((await post('auto', true, { cacheTtl: '30m' })).status, 409)
delete inheritedProfile.providers.openai.cacheRetention
assert.equal((await get()).body.providers[0].cacheDisabled, undefined)
assert.equal((await get()).body.providers[0].cacheTtl, '12h')
assert.equal((await post('auto', true, { cacheTtl: 'default' })).body.providers[0].cacheTtl, undefined)

// An unreadable image terminates locally before a transport can open.
{
  fakeCtx.llm.resolveModelInfo = async () => ({ inputModalities: ['image', 'text'] })
  const request = { provider: 'openai', model: 'gpt-test', messages: [
    { role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'sha256:abcd' } }] },
  ] }
  const result = []
  for await (const chunk of streamListener(request, next)) result.push(chunk)
  assert.equal(result.length, 1)
  assert.equal(result[0].reason.kind, 'error')
  assert.match(result[0].reason.failure.message, /attachment service is unavailable/)
  for await (const chunk of streamListener({ ...request, signal: AbortSignal.abort() }, next)) {
    assert.equal(chunk.reason.kind, 'aborted')
  }
}

async function inherited(ctx) {
  const { eligibleRoutes, runtime } = createRuntime(ctx, {})
  return (await runtime(eligibleRoutes()[0], state.body.providers[0])).settings
}
const resolved = await inherited(fakeCtx)
assert.equal(resolved.baseURL, 'https://inherited.example/v1')
assert.equal(resolved.apiKey, 'inherited-secret')

// --- inherited mode fails closed when the channel credential cannot resolve ---------------------
{
  delete process.env.DSH_OPENAI_KEY
  const unreachable = makeCtx({ credentials: { resolve: async () => undefined } })
  apply(unreachable, {})
  const unreachableListener = listeners.get('llm/stream')
  const chunks = []
  for await (const chunk of unreachableListener({ provider: 'openai', model: 'gpt-6-astra', messages: [], tools: [] }, next)) {
    chunks.push(chunk)
    break
  }
  assert.equal(chunks[0]?.type, 'finish')
  assert.equal(chunks[0]?.reason?.kind, 'error')
  assert.equal(chunks[0]?.reason?.failure?.code, 'INVALID_CONFIGURATION', 'unresolvable inherited credential fails closed')
}

// --- launch-environment snapshot is the ambient fallback without a credentials service ------------
{
  const oldKey = process.env.DSH_OPENAI_KEY
  process.env.DSH_OPENAI_KEY = 'ambient-secret'
  try {
    const ambient = makeCtx({ launchEnvironment: { get: (name) => (name === 'DSH_OPENAI_KEY' ? { value: 'launch-env-secret' } : undefined) } })
    const settings = await inherited(ambient)
    assert.equal(settings.baseURL, 'https://inherited.example/v1')
    assert.equal(settings.apiKey, 'launch-env-secret')
  } finally {
    if (oldKey === undefined) delete process.env.DSH_OPENAI_KEY
    else process.env.DSH_OPENAI_KEY = oldKey
  }
}

// --- disabled mode delegates every transport to DSH -------------------------------------------
const sse = await post('sse', false)
assert.equal(sse.status, 200)
assert.equal(sse.body.providers[0].transport, 'sse')
nextCalls = 0
assert.equal(streamListener({ provider: 'openai', model: 'gpt-6-astra', messages: [] }, next), nextMarker)
assert.equal(nextCalls, 1, 'off passes openai through')

// --- openai + websocket mode is taken over ----------------------------------------------------
const ws = await post('websocket', true)
assert.equal(ws.body.providers[0].transport, 'websocket')
nextCalls = 0
const takeover = streamListener({ provider: 'openai', model: 'gpt-6-astra', messages: [], tools: [] }, next)
assert.equal(nextCalls, 0, 'WS mode does not call next')
assert.equal(typeof takeover.next, 'function', 'WS mode returns an async chunk stream')
assert.equal(typeof takeover[Symbol.asyncIterator], 'function', 'stream is async-iterable')
assert.equal(typeof takeover.return, 'function', 'stream is closable')
await takeover.return()

// invalid transport rejected
const bad = await post('carrier-pigeon')
assert.equal(bad.status, 400)

console.log('intercept.mjs: all assertions passed')
