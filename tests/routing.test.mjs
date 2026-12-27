import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveSettings } from '../src/host/config.ts'
import { routeFor, turnKey, wsPayload, captureMetadata } from '../src/features/routing.ts'
import { configFingerprint } from '../src/features/continuation.ts'
import { RetryBudget, TransportError } from '../src/features/recovery.ts'

test('WS defaults and limits follow the stream policy, not the outer DSH retry budget', () => {
  const cfg = resolveSettings({})
  assert.equal(cfg.streamMaxRetries, 5)
  assert.equal(cfg.prewarm, true)
  assert.equal(resolveSettings({ prewarm: false }).prewarm, false)
  assert.equal(resolveSettings({ prewarm: true }).prewarm, true)
  assert.equal(cfg.streamIdleTimeoutMs, 300000)
  assert.equal(cfg.connectTimeoutMs, 15000)
  assert.equal(resolveSettings({ streamMaxRetries: 299 }).streamMaxRetries, 100)
  assert.equal(resolveSettings({ streamMaxRetries: 0 }).streamMaxRetries, 0)
  const budget = new RetryBudget(2, 'auto')
  const error = new TransportError('offline', { phase: 'connect' })
  const ms = budget.decide(error, false)
  assert.ok(ms >= 180 && ms <= 220)
  error.headers = { 'retry-after': '2' }
  assert.equal(budget.decide(error, false), 2000)
  assert.equal(budget.http, false)
  assert.equal(budget.decide(error, false), 2000)
  assert.equal(budget.http, true)
  error.headers = { 'retry-after': '0' }
  assert.equal(budget.decide(error, false), 0)
  assert.equal(budget.decide(error, false), 0)
  assert.throws(() => budget.decide(error, false), e => e.exhausted)
})

test('a checkpoint advances the window, while only a different turn changes its route', () => {
  const input = [{ type: 'message', role: 'user', content: 'prompt' }]
  const body = { input, model: 'model', tools: [] }
  const session = {}
  const user = { role: 'user', id: 'u1', source: { kind: 'user' } }
  const key = turnKey([user, { role: 'tool' }, { role: 'user', id: 'r', source: { kind: 'reminder' } }])
  const turn = routeFor(session, key, body)
  assert.equal(key, user.id)
  captureMetadata(turn, { 'x-codex-turn-state': 'bad\r\nheader: value' })
  assert.equal(turn.state, undefined)
  captureMetadata(turn, { 'X-Codex-Turn-State': 'turn-value' })
  assert.equal(routeFor(session, key, body), turn)
  const packet = wsPayload(body, turn, 'thread', 0, undefined, session.contextWindowId, true)
  assert.equal(packet.stream, true)
  assert.equal(packet.client_metadata['x-codex-turn-state'], 'turn-value')
  assert.equal(packet.client_metadata.ws_request_header_x_openai_internal_codex_responses_lite, 'true')
  const firstWindowId = session.contextWindowId
  assert.match(firstWindowId, /^[0-9a-f-]{36}$/)
  assert.equal(JSON.parse(packet.client_metadata['x-codex-turn-metadata']).context_window_id, firstWindowId)
  assert.deepEqual(body, { input, model: 'model', tools: [] })
  assert.equal(configFingerprint({ ...body, client_metadata: packet.client_metadata, stream_options: {} }), configFingerprint(body))
  const next = routeFor(session, turnKey([{ ...user, id: 'u2' }]), body)
  assert.notEqual(turn.id, next.id)
  assert.equal(next.state, undefined)
  assert.equal(session.contextWindowId, firstWindowId)
  captureMetadata(next, { 'x-codex-turn-state': 'sampling-state' })
  const window = { input: [{ type: 'compaction', encrypted_content: 'checkpoint' }] }
  const resumed = routeFor(session, 'u2', window)
  assert.equal(resumed, next)
  assert.notEqual(session.contextWindowId, firstWindowId)
  const secondWindowId = session.contextWindowId
  captureMetadata(resumed, { 'x-codex-turn-state': 'replacement-state' })
  assert.equal(resumed.state, 'sampling-state')
  assert.equal(routeFor(session, 'u2', window), resumed)
  assert.equal(session.window, 1)
  assert.equal(session.contextWindowId, secondWindowId)
  assert.equal(wsPayload(window, resumed, 'thread', session.window, undefined, session.contextWindowId).client_metadata['x-codex-window-id'], 'thread:1')
  const again = { input: [{ type: 'compaction', encrypted_content: 'another' }] }
  assert.equal(routeFor(session, 'u2', again), next)
  assert.equal(session.window, 2)
  assert.notEqual(session.contextWindowId, secondWindowId)
  const fresh = routeFor(session, 'u3', again)
  assert.notEqual(fresh.id, resumed.id)
  assert.equal(fresh.state, undefined)
  assert.equal(session.window, 2)
  const manual = routeFor(session, undefined, again)
  assert.notEqual(manual.id, fresh.id)
  assert.equal(manual.state, undefined)
})
