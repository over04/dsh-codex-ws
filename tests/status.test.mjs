import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createTransportStatus } from '../src/host/status.ts'
import { createSteeringStatus } from '../src/host/steering-status.ts'
import { registerSteering } from '../src/host/steer.ts'
import { steeringExchange } from '../src/features/steer.ts'

const scope = { provider: 'test', sessionId: 'first', model: 'team/a?b' }
function watch(status, selection = scope, transport = 'auto', enabled = true) {
  const res = new EventEmitter()
  res.setHeader = () => {}
  res.data = []
  res.write = message => res.data.push(message.trim().slice(6))
  res.end = message => { if (message) res.write(message); res.ended = true; res.emit('close') }
  status.watch({ url: '/codex-ws/state?' + new URLSearchParams(selection) }, res,
    [{ provider: selection.provider, enabled, transport, fast: 'disabled' }])
  return res
}

test('remote progress requires the exact opted-in provider even for identical session and command IDs', () => {
  const status = createTransportStatus()
  const connect = provider => {
    const res = Object.assign(new EventEmitter(), { data: [], setHeader() {}, write(data) { this.data.push(data.trim()) }, end() {} })
    const query = new URLSearchParams({ provider, sessionId: 's', compaction: 'c' })
    status.watch({ url: '/codex-ws/state?' + query }, res, ['a', 'b', 'c'].map(id => ({
      provider: id, enabled: id !== 'c', remoteCompact: true, transport: 'sse', fast: 'disabled' })))
    return res
  }
  const a = connect('a'), b = connect('b')
  assert.equal(connect('c').statusCode, 204)
  const finish = status.compacting('s', 'a', 'c')
  finish()
  assert.deepEqual(a.data, ['data: false', 'data: true', 'data: false'])
  assert.deepEqual(b.data, ['data: false'])
  status.dispose()
})

test('auto mode reports the current conversation and ignores auxiliary calls and late results', () => {
  const status = createTransportStatus()
  const first = watch(status)
  const others = [{ sessionId: 'other' }, { model: 'other' }, { provider: 'other' }].map(patch => watch(status, { ...scope, ...patch }))
  const stale = status.observe(scope)
  const update = status.observe(scope)
  update('sse')
  stale('websocket')
  assert.equal(status.observe({ ...scope, purpose: 'session-title' }), undefined)
  assert.equal(status.observe({ ...scope, sessionId: undefined }), undefined)
  assert.deepEqual(first.data, ['websocket', 'sse'])
  assert.ok(others.every(viewer => viewer.data.join() === 'websocket'))
  const reopened = watch(status)
  assert.deepEqual(reopened.data, ['sse'])
  first.end()
  status.observe(scope)('websocket')
  assert.deepEqual(first.data, ['websocket', 'sse'])
  assert.deepEqual(reopened.data, ['sse', 'websocket'])
  status.reset(scope.provider, 'sse')
  assert.equal(reopened.data.at(-1), 'sse')
  assert.equal(reopened.ended, true)
  assert.equal(others.at(-1).ended, undefined)
  update('sse')
  assert.deepEqual(watch(status).data, ['websocket'])
  assert.equal(watch(status, { sessionId: 'first', compaction: 'job' }, 'auto', false).statusCode, 204)
  assert.equal(watch(status, scope, 'auto', false).statusCode, 204)
  assert.equal(watch(status, scope, 'sse').statusCode, 204)
  status.dispose()
  assert.ok(others.every(viewer => viewer.ended))
})

function steerFixture(patch = {}) {
  const status = createSteeringStatus(), listeners = [], nextStep = [], nextTurn = [], transcript = [], frames = []
  const preferences = { enabled: true, steering: true, transport: 'websocket', ...patch }
  const selection = { provider: 'relay', model: 'main' }
  const signal = new AbortController()
  const session = { id: 'active', append(type, msg) { assert.equal(type, 'user/message'); transcript.push(msg) } }
  const event = data => { for (const listener of listeners) listener(session, { type: 'agent/inbox/spliced', data }) }
  const agent = { session, status: 'running', model: { current: () => selection }, inbox: {
    nextStep, nextTurn, remove(id) {
      const index = nextStep.findIndex(msg => msg.id === id)
      if (index < 0) return false
      nextStep.splice(index, 1)
      event({ target: 'next-step', inserted: [], removedCount: 1 })
      return true
    },
  } }
  const agents = new Map([[session.id, agent]])
  const ctx = { on: (_name, listener) => listeners.push(listener), get: () => agents }
  const source = registerSteering(ctx, { preferences: () => preferences, steering: status })
    ({ ...selection, sessionId: session.id, signal: signal.signal, messages: [] }, preferences)
  const watch = id => {
    const res = Object.assign(new EventEmitter(), { readings: [], setHeader() {},
      write(value) { this.readings.push(JSON.parse(value.trim().slice(6))) }, end() { this.emit('close') } })
    status.watch({ url: '/codex-ws/state?sessionId=' + id }, res)
    return res.readings
  }
  const publish = (id, target = 'next-step', content = [{ type: 'text', text: id }]) => {
    const message = { id, role: 'user', source: { kind: 'user', rpcId: 'rpc-' + id }, content }
    ;(target === 'next-step' ? nextStep : nextTurn).push(message)
    event({ target, inserted: [message] })
    return message
  }
  const exchange = source && steeringExchange(source, data => { frames.push(JSON.parse(data)); return true })
  const created = (id, previous_response_id) => exchange?.handle({ type: 'response.created', response: { id, previous_response_id } })
  return { status, source, signal, nextStep, nextTurn, transcript, frames, publish, watch, exchange, created }
}

test('only a real active response takes the exact pure-text inbox head and commits on successor once', () => {
  const f = steerFixture(), own = f.watch('active'), other = f.watch('other')
  assert.deepEqual(own.at(-1), { active: false, items: [] })
  f.created('old')
  assert.equal(own.at(-1).active, true)
  const explicit = f.publish('explicit', 'next-turn')
  assert.equal(f.frames.length, 0)
  const message = f.publish('now')
  assert.deepEqual(f.frames, [{ type: 'response.steer', previous_response_id: 'old', input: 'now' }])
  assert.deepEqual(own.at(-1).items.at(-1), { messageId: 'now', requestId: 'rpc-now', kind: 'realtime' })
  assert.equal(own.at(-1).active, false)
  f.exchange.handle({ type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'old' } })
  assert.deepEqual(f.nextStep, [message])
  assert.deepEqual(f.transcript, [])
  f.exchange.handle({ type: 'response.completed', response: { id: 'old', output: [] } })
  f.created('successor', 'old')
  assert.deepEqual(f.transcript, [message])
  assert.deepEqual(f.nextStep, [])
  assert.deepEqual(f.nextTurn, [explicit])
  assert.deepEqual(other, [{ active: false, items: [] }])
  f.exchange.close(); f.status.dispose()
})

test('steer refusal, edit before successor, unavailable WS, and an attachment retain native input', () => {
  for (const patch of [{ steering: false }, { transport: 'sse' }]) {
    const f = steerFixture(patch)
    assert.equal(f.source, undefined)
    const item = f.publish('fallback')
    assert.deepEqual(f.nextStep, [item])
    f.status.dispose()
  }
  const f = steerFixture(), reading = f.watch('active')
  f.created('old')
  const msg = f.publish('one')
  f.exchange.handle({ type: 'response.steer.failed', steer: { previous_response_id: 'old' } })
  assert.deepEqual(f.nextStep, [msg])
  assert.deepEqual(f.transcript, [])
  assert.equal(reading.at(-1).items.at(-1).kind, 'fallback')
  f.exchange.close(); f.status.dispose()

  const g = steerFixture(), statuses = g.watch('active')
  g.created('old')
  const original = g.publish('edited')
  g.exchange.handle({ type: 'response.steer.accepted', steer: { id: 'steer', previous_response_id: 'old' } })
  g.exchange.handle({ type: 'response.completed', response: { id: 'old', output: [] } })
  const edited = { ...original, content: [{ type: 'text', text: 'new text' }] }
  g.nextStep[0] = edited
  g.created('successor', 'old')
  assert.ok(statuses.some(reading => reading.items.some(item => item.messageId === 'edited' && item.kind === 'fallback')))
  assert.deepEqual(g.transcript, [])
  assert.deepEqual(g.nextStep, [edited])
  g.exchange.close(); g.status.dispose()

  const h = steerFixture()
  h.created('old')
  h.publish('image', 'next-step', [{ type: 'image' }])
  h.publish('text')
  assert.equal(h.frames.length, 0, 'Do not allow a later text to jump native inbox order')
  assert.equal(h.nextStep.length, 2)
  h.exchange.close(); h.status.dispose()
})
