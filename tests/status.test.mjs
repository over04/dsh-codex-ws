import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createTransportStatus } from '../src/host/status.ts'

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
