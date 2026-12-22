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
  assert.equal(cfg.streamIdleTimeoutMs, 300000)
  assert.equal(cfg.connectTimeoutMs, 15000)
  assert.equal(resolveSettings({ streamMaxRetries: 299 }).streamMaxRetries, 100)
  assert.equal(resolveSettings({ streamMaxRetries: 0 }).streamMaxRetries, 0)
  const budget = new RetryBudget(2, false)
  const error = new TransportError('offline', { phase: 'connect' })
  const ms = budget.decide(error, false)
  assert.ok(ms >= 180 && ms <= 220)
  error.headers = { 'retry-after': '2' }
  assert.equal(budget.decide(error, false), 2000)
  assert.equal(budget.http, false)
  assert.equal(budget.decide(error, false), 2000)
  assert.equal(budget.http, true)
  error.headers = { 'retry-after-ms': '0' }
  assert.equal(budget.decide(error, false), 0)
  assert.equal(budget.decide(error, false), 0)
  assert.throws(() => budget.decide(error, false), e => e.exhausted)
})

test('turn state survives a tool call and socket loss, without crossing a user turn or a compaction boundary', () => {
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
  const packet = wsPayload(body, turn, 'thread', 0)
  assert.equal(packet.client_metadata['x-codex-turn-state'], 'turn-value')
  assert.deepEqual(body, { input, model: 'model', tools: [] })
  assert.equal(configFingerprint({ ...body, client_metadata: packet.client_metadata, stream_options: {} }), configFingerprint(body))
  const next = routeFor(session, turnKey([{ ...user, id: 'u2' }]), body)
  assert.notEqual(turn.id, next.id)
  assert.equal(next.state, undefined)
  const window = { input: [{ type: 'compaction', encrypted_content: 'checkpoint' }] }
  const resumed = routeFor(session, 'u2', window)
  assert.notEqual(next.id, resumed.id)
  assert.equal(routeFor(session, 'u2', window), resumed)
  assert.equal(session.window, 1)
  assert.equal(wsPayload(window, resumed, 'thread', session.window).client_metadata['x-codex-window-id'], 'thread:1')
})
