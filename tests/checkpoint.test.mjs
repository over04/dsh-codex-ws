import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkpointBlock } from '../src/features/checkpoint.ts'
import { hiddenTokens, retainedUsers, textTokens, trimToolSuffix } from '../src/features/retention.ts'
import { buildCreateBody, projectOptions } from '../src/features/responses.ts'
import { pressureRange } from '../src/host/pressure.ts'

const route = { provider: 'channel', model: 'm1', source: 'dsh', baseURL: 'https://example.invalid/v1', verbosity: '' }
const options = { sessionId: 'same', provider: route.provider, model: route.model }
const checkpoint = { type: 'compaction', encrypted_content: 'opaque' }
const text = text => ({ type: 'input_text', text })
const user = (...content) => ({ type: 'message', role: 'user', content })
const saved = block => ({ role: 'user', source: { kind: 'compact-checkpoint' }, content: [block] })
const create = (messages, extra = {}, profile = {}) => buildCreateBody(route, { ...options, messages, ...extra }, { transport: 'auto', profile })

test('V2 uses 64,000 UTF-8 tokens, retains newest first, and cuts the middle on code point boundaries', () => {
  const latest = user(text('🟢'.repeat(63997)))
  const earlier = user(text('中文' + 'A'.repeat(12) + '测试'))
  assert.equal(textTokens('a你'), 1)
  assert.equal(textTokens('a你🟢b'), 3)
  assert.deepEqual(retainedUsers([user(text('discard')), earlier, latest]),
    [user(text('中文…3 tokens truncated…测试')), latest])
  assert.equal(earlier.content[0].text, '中文' + 'A'.repeat(12) + '测试')
  assert.deepEqual(retainedUsers([user(text('a你🙂你b'))], 1), [user(text('a…2 tokens truncated…b'))])
  assert.deepEqual(retainedUsers([user(text('A'))]), [user(text('A'))])
  const image = { type: 'codex_image' }
  assert.deepEqual(retainedUsers([earlier, user(text('left'), image, text('end'))], 1844), [user(text('end'))])
  assert.deepEqual(retainedUsers([earlier, user(image)], 1843), [])
  assert.equal(hiddenTokens([user(image), { ...checkpoint, encrypted_content: 'a'.repeat(120001) }]), 1844 + 10001)
})

test('durable images use DSH references, rehydrate on replay and never enter title or other-origin calls', async () => {
  const ref = { attachmentId: 'sha256:' + '1'.repeat(64), mediaType: 'image/png', bytes: 2, width: 1, height: 1 }
  let reads = 0
  const projection = { modelInfo: () => ({ inputModalities: ['text', 'image'] }), imageLimits: () => ({}),
    readImage(r) { assert.deepEqual(r, ref); reads++; return { mediaType: r.mediaType, data: Uint8Array.of(1, 2) } } }
  const build = async (messages, cfg = route, extra = {}) => {
    const userItems = []
    const project = await projectOptions({ ...options, messages, ...extra }, projection, cfg)
    return { ...buildCreateBody(cfg, project, { transport: 'auto', userItems }), userItems }
  }
  const initial = await build([{ role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: 'look' }, { type: 'image', attachment: ref }] }])
  const block = checkpointBlock(route, [...retainedUsers(initial.userItems), checkpoint], 'sse', 3)
  assert.doesNotMatch(JSON.stringify(block), /data:image|base64/)
  const history = [saved(JSON.parse(JSON.stringify(block)))]
  const replay = await build(history)
  assert.equal(replay.window, 3)
  assert.deepEqual(replay.body.input, [...initial.body.input, checkpoint])
  assert.deepEqual(replay.userItems, initial.userItems)
  assert.equal(reads, 2)
  for (const isolated of [await build(history, route, { purpose: 'session-title' }),
    await build(history, { ...route, baseURL: 'https://other.invalid/v1' }),
    await build(history, route, { provider: 'other' })]) {
    assert.equal(isolated.window, 0)
    assert.deepEqual(isolated.body.input, [user(text('look'))])
  }
  assert.equal(reads, 2)
  await assert.rejects(projectOptions({ ...options, messages: history }, { ...projection, imageLimits: () => ({ maxRequestImageBytes: 1 }) }, route),
    { code: 'IMAGE_OFFLOAD_REQUIRED' })
})

test('same-origin V2 model downshift carries opaque state; auxiliary, legacy and other channels stay separate', () => {
  const history = [saved(checkpointBlock(route, [checkpoint], 'ws-delta', 2))]
  const main = create(history)
  const other = create(history, { model: 'small' })
  assert.deepEqual(other.body.input, [checkpoint])
  assert.equal(other.window, 2)
  assert.equal(main.requestId, other.requestId)
  assert.notEqual(main.requestId, options.sessionId)
  assert.notEqual(main.requestId, create(history, { purpose: 'compaction' }).requestId)
  assert.notEqual(main.requestId, create(history, { provider: 'other' }).requestId)
  assert.notEqual(main.requestId, create(history, { sessionId: 'fork' }).requestId)
  const legacy = [saved(checkpointBlock(route, [checkpoint], 'compact'))]
  assert.equal(create(legacy, { model: 'small' }).window, 0)
  const disabled = { promptCacheKeyMode: 'disabled' }
  const override = { models: [{ id: 'm1', compat: disabled }] }
  for (const profile of [override, { compat: disabled }, { cacheRetention: 'none' }]) {
    const result = create(history, {}, profile)
    assert.equal(result.body.prompt_cache_key, undefined)
    assert.equal(result.requestId, main.requestId)
  }
  const enabled = { compat: disabled, modelOverrides: { m1: { compat: { promptCacheKeyMode: 'enabled' } } } }
  assert.equal(create(history, {}, enabled).body.prompt_cache_key, main.requestId)
})

test('a new system section is separated without rewriting user text or tool arguments', () => {
  const blocks = [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }]
  const { body } = create([{ role: 'system', content: blocks }, { role: 'user', content: blocks }])
  assert.deepEqual(body.input.map(i => i.content[0].text), ['one\n\ntwo', 'onetwo'])
})

test('tool overflow only rewrites the necessary continuous result suffix, with intact correlation', () => {
  const tool = id => Object.freeze({ type: 'function_call_output', call_id: id, output: 'x'.repeat(8000) })
  const original = Object.freeze([tool('old'), user(text('later')), tool('a'), tool('b')])
  const shortened = trimToolSuffix(original, 1500)
  assert.equal(shortened[2], original[2])
  assert.deepEqual(shortened[3], { ...tool('b'), output: 'Output exceeded the available model context and was truncated' })
  assert.equal(trimToolSuffix(original, 3000)[2].output, shortened[3].output)
  assert.equal(trimToolSuffix(original, 5000), undefined)
  assert.equal(original[3].output.length, 8000)
})

test('Codex counts ciphertext before the next billed response but does not double count provider usage', () => {
  const message = saved(checkpointBlock(route, [{ ...checkpoint, encrypted_content: 'z'.repeat(120000) }], 'sse'))
  const events = [{ type: 'user/message', data: message },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [] } } }]
  const session = { surface: { nodes: [0, 1] }, eventAt: i => events[i], deriveEventMessage: ev => ev.data }
  const price = { totalTokens: 80000, nodes: [{ seq: 0, tokens: 100 }, { seq: 1, tokens: 200 }] }
  assert.equal(pressureRange(session, price, 100000, false).plan.selectionTokens, 10300)
  assert.equal(pressureRange(session, { ...price, baseline: { kind: 'usage' } }, 100000, false), null)
  assert.equal(pressureRange(session, { ...price, totalTokens: 79999 }, 100000, false), null)
})

test('steering bills both responses but only the matched final window drives compaction', () => {
  const response = { codexWsSteered: true, codexWsSteerUsage: { total: 149000, priorTokens: 72000 } }
  const message = { role: 'assistant', content: [], source: { provider: 'demo', replayState: { response } } }
  const session = { surface: { nodes: [2] }, eventAt: () => ({ type: 'assistant/message', data: { message } }),
    requestHeader: () => ({ config: { provider: 'demo' } }) }
  const price = { totalTokens: 150000, baseline: { kind: 'usage', tokens: 149000 }, nodes: [{ seq: 2, tokens: 5000 }] }
  assert.equal(pressureRange(session, price, 100000, false), null)
  assert.ok(pressureRange(session, { ...price, totalTokens: 162000 }, 100000, false))
  assert.ok(pressureRange(session, { ...price, baseline: { kind: 'estimated' } }, 100000, false))
  assert.ok(pressureRange(session, { ...price, surfaceTokens: 91000 }, 100000, false))
  session.requestHeader = () => ({ config: { provider: 'other' } })
  assert.ok(pressureRange(session, price, 100000, false))
})
