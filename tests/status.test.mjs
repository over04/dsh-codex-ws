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
