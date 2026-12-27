import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { createProviderStore } from '../src/client/adapter.ts'
import { createPresetControl } from '../src/client/model-preset.ts'
import { bindSteeringSubmit, createSteeringBridge } from '../src/client/steering.ts'
import { videoBadgeStyle } from '../src/client/video-setting.ts'
import { allowsVideo, MODEL_PRESETS, modelPreset } from '../src/shared/contracts.ts'

const primary = { provider: 'relay', enabled: true, transport: 'websocket', fast: 'disabled', remoteCompact: false, responsesLite: true }
const second = { provider: 'other', enabled: true, transport: 'sse', fast: 'fast', remoteCompact: true, responsesLite: false }
const third = { provider: 'prep', enabled: true, transport: 'auto', fast: 'disabled', remoteCompact: true, responsesLite: true, asyncCompact: true,
  postTurnCompactPercent: 72, asyncCompactPercent: 70 }
const fourth = { provider: 'defaults', enabled: true, transport: 'auto', fast: 'disabled', remoteCompact: true, responsesLite: true,
  postTurnCompactPercent: 65, asyncCompact: true }
const pristine = { provider: 'pristine', enabled: true, transport: 'sse', fast: 'disabled', remoteCompact: false, responsesLite: 'auto' }
const preset = { ...pristine, provider: 'preset', modelPresets: { 'a/b': 'lite-low' } }
const ok = providers => ({ ok: true, json: async () => ({ providers }) })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('the browser marks a native submission by exact request ID before echo and reverts on protocol fallback', async () => {
  const streams = new Map()
  const { bridge, ...state } = createSteeringBridge(url => {
    const id = new URL(url, 'https://unused.invalid').searchParams.get('sessionId')
    const stream = { url, close() { this.closed = true }, deliver(value) { this.onmessage({ data: JSON.stringify(value) }) } }
    streams.set(id, stream)
    return stream
  })
  const client = { bridge, ...state }
  const unsubA = bridge.subscribe('A', () => {}), unsubB = bridge.subscribe('B', () => {})
  const A = streams.get('A'), B = streams.get('B')
  assert.match(A.url, /steering=1&sessionId=A/)
  const active = { active: true, items: [] }, noWs = { active: false, items: [] }
  A.deliver(active); B.deliver(noWs)
  const stable = bridge.getSnapshot('A')
  A.deliver(active)
  assert.strictEqual(bridge.getSnapshot('A'), stable)
  let issued = 0, nativeSession, closingOutcome = 'success', beforeReceipt
  const sessionA = { sessionId: 'A', beginSubmission() { return { requestId: `request-${++issued}` } } }
  const sessionB = { ...sessionA, sessionId: 'B' }
  const controller = { async sendSession(session, text, attachments, mode, signal, accept) {
    nativeSession = session
    const submission = session.beginSubmission({ text, attachments, mode })
    beforeReceipt?.(session, submission, signal, accept)
    return { kind: closingOutcome }
  } }
  const original = controller.sendSession
  const restore = bindSteeringSubmit(controller, client)
  const signal = new AbortController().signal, accept = () => {}
  beforeReceipt = (s, submission, passedSignal, passedAccept) => {
    assert.equal(s.sessionId, 'A')
    assert.equal(passedSignal, signal)
    assert.equal(passedAccept, accept)
    assert.deepEqual(bridge.getSnapshot('A').items, [{ requestId: submission.requestId, kind: 'realtime' }])
    assert.deepEqual(bridge.getSnapshot('B').items, [])
  }
  await controller.sendSession(sessionA, 'normal', [], 'steer', signal, accept)
  const confirmed = { messageId: 'message-1', requestId: 'request-1', kind: 'realtime' }
  A.deliver({ active: false, items: [confirmed] })
  assert.deepEqual(bridge.getSnapshot('A').items, [confirmed])
  const fallback = { ...confirmed, kind: 'fallback' }
  A.deliver({ active: false, items: [fallback] })
  assert.deepEqual(bridge.getSnapshot('A').items, [fallback])

  beforeReceipt = undefined
  await controller.sendSession(sessionA, 'no active WS', [], 'steer', signal)
  assert.strictEqual(nativeSession, sessionA)
  A.deliver(active)
  await controller.sendSession(sessionA, 'explicit queue', [], 'queue', signal)
  assert.strictEqual(nativeSession, sessionA)
  await controller.sendSession(sessionA, 'attachment', ['file'], 'steer', signal)
  assert.strictEqual(nativeSession, sessionA)
  await controller.sendSession(sessionB, 'different session', [], 'steer', signal)
  assert.strictEqual(nativeSession, sessionB)
  closingOutcome = 'error'
  await controller.sendSession(sessionA, 'rejected', [], 'steer', signal)
  assert.deepEqual(bridge.getSnapshot('A').items, [])
  A.onerror()
  assert.equal(bridge.getSnapshot('A'), undefined)
  restore(); unsubA(); unsubB(); client.dispose()
  assert.equal(A.closed && B.closed, true)
  assert.strictEqual(controller.sendSession, original)
})

test('model presets are explicit and the accessible bilingual guide explains each choice', () => {
  const model = 'gpt-6.3-astra'
  assert.equal(modelPreset(pristine, model), 'third-party')
  assert.equal(modelPreset({ modelPresets: { [model]: 'standard' } }, model), 'standard')
  assert.equal(allowsVideo(pristine, model), false)
  assert.equal(videoBadgeStyle([pristine]), '')
  assert.equal(allowsVideo({ ...pristine, videoModels: { [model]: true } }, model), true)
  assert.deepEqual(MODEL_PRESETS, ['third-party', 'standard', 'lite-low', 'lite-medium', 'lite-low-basic', 'lite-detailed'])
  for (const zh of [true, false]) {
    const changes = []
    let expanded = false
    const Control = createPresetControl({
      createElement: (type, props, ...children) => ({ type, props, children }),
      useState: () => [expanded, next => { expanded = next }], useId: () => 'preset',
    })
    function render(disabled = false) {
      const panel = Control({ zh, disabled, value: 'third-party', change: preset => changes.push(preset) })
      const [row, guide] = panel.children
      const [heading, select] = row.children
      const [label, button] = heading.children
      assert.equal(label.props.htmlFor, select.props.id)
      assert.equal(button.props['aria-controls'], guide.props.id)
      assert.equal(button.props['aria-expanded'], !guide.props.hidden)
      return { button, guide, select }
    }
    const { button, select, guide } = render()
    assert.equal(guide.props.hidden, true)
    assert.equal(select.props['aria-label'], zh ? 'Codex 预设' : 'Codex preset')
    assert.deepEqual(select.children[0].map(option => option.props.value), MODEL_PRESETS)
    assert.equal(button.type, 'button')
    assert.equal(button.props.type, 'button')
    assert.equal(button.props['aria-label'], zh ? '预设说明' : 'Preset guide')
    const icon = button.children[0]
    assert.equal(icon.type, 'svg')
    assert.equal(icon.props['aria-hidden'], true)
    assert.deepEqual(icon.children.map(node => node.type), ['circle', 'path', 'circle'])
    button.props.onClick()
    const shown = render()
    const details = shown.guide.children[0].children[0].map(node => node.children[0])
    assert.deepEqual(details.filter((_, i) => i % 2 === 0), select.children[0].map(option => option.children[0]))
    for (const name of ['GPT-5.5', 'GPT-6.3 Astra', 'GPT-6.2 Sol', 'GPT-6 Sol', 'GPT-6 Luna', 'Daybreak Blue', 'Daybreak Red']) {
      assert.ok(details.some(text => text.includes(name)))
    }
    assert.match(shown.guide.children[1], zh ? /Responses Lite 优先/ : /take precedence/)
    shown.button.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.equal(render().guide.props.hidden, true)
    for (const value of ['third-party', 'unknown', 'lite-medium']) select.props.onChange({ currentTarget: { value } })
    render(true).select.props.onChange({ currentTarget: { value: 'standard' } })
    assert.deepEqual(changes, ['lite-medium'])
  }
})

test('installed client registers the provider card and a read-only status before the model', async () => {
  let plugin, dispose, selection = { provider: primary.provider, model: 'a/b' }
  const streams = [], effects = [], updates = [], writes = []
  const slots = new Map()
  const listeners = new Map()
  const off = []
  const listen = (name, cb) => { listeners.set(name, cb); return () => listeners.delete(name) }
  const directory = { getSnapshot: () => ({ current: selection }), subscribe: () => () => {} }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: value => [value, next => updates.push(next)],
    useId: () => 'model-preset',
    useEffect: setup => effects.push(setup()),
    useSyncExternalStore(subscribe, snapshot) {
      off.push(subscribe(() => {}))
      return snapshot()
    },
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: {
      __ModuleLoader__: { load: entry => { plugin = entry.factory(() => React) } },
      addEventListener: listen, removeEventListener: name => listeners.delete(name),
    },
    document: { documentElement: { lang: 'zh-CN' } },
    URLSearchParams, fetch: async (_, init) => {
      if (init) writes.push(JSON.parse(init.body))
      return ok([primary, second, third, fourth, pristine, preset, { ...primary, provider: 'disabled', enabled: false }])
    },
    EventSource: class {
      constructor(url) { this.url = url; this.events = new Map(); streams.push(this) }
      addEventListener(name, callback) { this.events.set(name, callback) }
      close() { this.closed = true }
    },
  })
  plugin.apply({
    slots: {
      inject: (_, setup) => setup(),
      register: (options, component) => slots.set(options.name, { component, options }),
    },
    effect: setup => { dispose = setup() }, on: listen, remote: { $on: listen },
    modelDirectories: { directoryFor: id => {
      if (id !== 'active') throw Error('detached')
      return { store: directory }
    } },
  })
  assert.deepEqual([...slots.keys()], ['settings.models.provider-card', 'conversation.input.right', 'conversation.input.model.options'])
  const option = slots.get('conversation.input.model.options')
  const card = slots.get('settings.models.provider-card')
  assert.equal(card.options.key, 'llm-pi-ai')
  const status = slots.get('conversation.input.right')
  const props = status.options.inject('active')
  const transport = () => status.component(props)?.children[0] ?? null
  const menu = () => option.component({ ...option.options.inject('active'), locked: true })
  assert.equal(transport(), null)
  await tick()
  assert.equal(menu().props.allowPersistent, false, 'panel does not imply Persistent permission')
  assert.equal(menu().props.locked, true, 'locked selections retain the panel')
  const label = () => {
    const node = transport()
    const status = node.type(node.props).children[0]
    const badge = status.type(status.props)
    assert.equal(badge.type, 'span')
    assert.equal(badge.props.onClick, undefined)
    assert.equal(badge.props.title, node.props.fixed === 'sse' ? 'SSE' : 'WebSocket')
    return badge.children[0]
  }
  assert.equal(label(), 'WS')
  selection = { provider: 'other', model: 'a/b' }
  assert.equal(label(), 'SSE')
  assert.equal(streams.length, 2)
  for (const stream of streams) {
    assert.match(stream.url, /&recovery=1/)
    stream.events.get('timing')({ data: JSON.stringify({ firstMs: 50, elapsedMs: 2000, generationMs: 1000, outputTokens: 40 }) })
    assert.equal(updates.at(-1), '首个输出 0.05 秒 · 全程平均 20.0 tok/s · 引擎生成 40.0 tok/s')
  }
  selection = { provider: 'completions', model: 'a/b' }
  assert.equal(transport(), null)
  assert.equal(menu(), null)
  selection = { provider: 'disabled', model: 'a/b' }
  assert.equal(status.component(props), null, 'disabled providers also keep the native theme button')
  assert.equal(menu(), null)
  assert.equal(status.component(status.options.inject('closed')), null)
  const view = (provider, configured = true) => card.component({ provider: { provider }, configured })
  assert.equal(view('relay', false), null)
  assert.equal(view('completions'), null)
  const panel = view('relay').children[0]
  assert.equal(panel.children[1].props.className, 'bar')
  assert.equal(panel.children[1].children[0].children[0], 'Codex 模式')
  assert.equal(panel.children[1].children[1].children[0], '全部恢复默认')
  assert.equal(panel.children[1].children[1].props.disabled, false)
  assert.equal(panel.children[1].children[2].props.role, 'switch')
  assert.equal(panel.children[1].children[2].props['aria-checked'], true)
  assert.equal(view('pristine').children[0].children[1].children[1].props.disabled, true)
  const reset = view('preset').children[0].children[1].children[1]
  assert.equal(reset.props.disabled, false, 'an explicit model preset alone enables reset')
  reset.props.onClick()
  await tick()
  assert.deepEqual(writes.pop(), {
    provider: 'preset', transport: 'sse', steering: false, fast: 'disabled', responsesLite: 'auto', remoteCompact: false,
    resetModelPresets: true, cacheTtl: 'default', postTurnCompactPercent: 0, asyncCompact: false, asyncCompactPercent: 65,
  })
  const modelSelect = (model, disabled = false) => {
    const controls = view('preset').props.renderModel({ model, disabled, inputs: null })
    const node = controls.children.find(child => child?.props?.value)
    return node.type(node.props).children[0].children[1]
  }
  assert.equal(modelSelect('custom').props.value, 'third-party')
  assert.equal(modelSelect('a/b', true).props.disabled, true)
  const saved = modelSelect('a/b')
  assert.equal(saved.props.value, 'lite-low')
  saved.props.onChange({ currentTarget: { value: 'lite-medium' } })
  await tick()
  assert.deepEqual(writes.pop(), { provider: 'preset', model: 'a/b', modelPreset: 'lite-medium' })
  assert.equal(panel.children.slice(3).some(Boolean), false, 'no extra hint below the settings')
  const controls = panel.children[2]
  assert.deepEqual(controls.children.filter(Boolean).map(group => Array.from(group.children[1].children[0], b => b.children[0])), [
    ['WS 优先', 'WebSocket', 'SSE'], ['禁用', '启用'], ['禁用', 'Fast', 'Ultrafast'], ['跟随预设', '启用', '禁用'], ['启用', '禁用'], ['默认', '30 分钟', '12 小时'],
  ])
  const optionGroup = (provider, name) => view(provider).children[0].children[2].children.find(group => group?.props?.['aria-label'] === name)
  const selected = (provider, name, position) => optionGroup(provider, name).children[1].children[0][position].props['aria-pressed']
  for (const name of ['relay', 'other', 'prep', 'defaults']) {
    for (const group of view(name).children[0].children[2].children.filter(Boolean)) {
      assert.equal(group.children.length, 2, `no inline hint in ${name}/${group.props['aria-label']}`)
    }
  }
  assert.equal(selected('pristine', '传输方式', 2), true)
  assert.equal(selected('pristine', '远程压缩', 1), true)
  assert.equal(selected('pristine', 'Responses Lite', 0), true)
  assert.equal(selected('relay', 'Responses Lite', 1), true)
  optionGroup('relay', 'Responses Lite').children[1].children[0][0].props.onClick()
  await tick()
  assert.deepEqual(writes.pop(), { provider: 'relay', responsesLite: 'auto' })
  assert.equal(selected('relay', '远程压缩', 1), true)
  assert.equal(selected('relay', '实时追加指令', 0), true)
  assert.equal(optionGroup('relay', '异步预压缩'), undefined)
  assert.equal(optionGroup('relay', '轮末自动压缩'), undefined)
  assert.equal(optionGroup('relay', '轮末压缩阈值'), undefined)
  assert.equal(optionGroup('relay', '预压缩阈值'), undefined)
  assert.equal(selected('other', 'Responses Lite', 2), true)
  assert.equal(selected('other', '远程压缩', 0), true)
  assert.equal(selected('other', '轮末自动压缩', 0), true)
  assert.equal(selected('other', '异步预压缩', 0), true)
  assert.equal(optionGroup('other', '实时追加指令'), undefined)
  assert.equal(optionGroup('other', '轮末压缩阈值'), undefined)
  assert.equal(optionGroup('other', '预压缩阈值'), undefined)
  assert.equal(selected('prep', '轮末自动压缩', 1), true)
  const prepPost = optionGroup('prep', '轮末压缩阈值')
  assert.equal(prepPost.children[0].props.className, 'head')
  assert.equal(prepPost.children[0].children[1].children[0], '恢复默认')
  assert.equal(prepPost.children[0].children[1].props.disabled, false)
  assert.equal(prepPost.children[1].props.className, 'field')
  assert.equal(prepPost.children[1].children[0].props.inputMode, 'numeric')
  assert.equal(prepPost.children[1].children[0].props.value, '72')
  assert.equal(prepPost.children[1].children[1].children[0], '%')
  const prepAsync = optionGroup('prep', '预压缩阈值')
  assert.equal(prepAsync.children[0].children[1].props.disabled, false)
  assert.equal(prepAsync.children[1].children[0].props.placeholder, '65')
  assert.equal(prepAsync.children[1].children[0].props.value, '70')
  const defPost = optionGroup('defaults', '轮末压缩阈值')
  assert.equal(defPost.children[0].children[1].props.disabled, true)
  assert.equal(defPost.children[1].children[0].props.value, '65')
  const defAsync = optionGroup('defaults', '预压缩阈值')
  assert.equal(defAsync.children[0].children[1].props.disabled, true)
  assert.equal(defAsync.children[1].children[0].props.value, '65')
  for (const cleanup of effects) cleanup()
  assert.ok(streams.every(stream => stream.closed))
  for (const unsub of off) unsub()
  dispose()
  assert.equal(listeners.size, 0)
})

test('only a matching remote compaction changes the native running label', () => {
  let plugin, stream, state, cleanup, selected
  const rows = new Map()
  const originals = ['compaction', 'manual-compaction'].map(key => ({
    options: { key }, locale: 'chat', component: () => null, inject: () => ({}),
  }))
  const React = {
    createElement: (type, props) => ({ type, props }),
    useState: () => [state, value => { state = value }],
    useSyncExternalStore(_, snapshot) {
      const value = snapshot()
      return Array.isArray(value) ? [selected] : value
    },
    useEffect: setup => { cleanup ??= setup() },
  }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: entry => { plugin = entry.factory(() => React) } } },
    document: { documentElement: { lang: 'zh-CN' } }, URLSearchParams,
    EventSource: class { constructor(url) { this.url = url; stream = this } close() {} },
  })
  const directory = { subscribe() {}, getSnapshot: () => ({ current: { provider: 'other', model: 'test' } }) }
  plugin.apply({ effect() {}, modelDirectories: { directoryFor: () => ({ store: directory }) }, slots: {
    inject(name, setup) { if (name === 'conversation.chat.node') setup() },
    entriesOfSlot: () => originals,
    register(options, render) { rows.set(options.key, { options, render }); return () => {} },
  } })
  for (const entry of originals) {
    state = ''; cleanup = undefined
    const { options, render } = rows.get(entry.options.key)
    assert.equal(options.inject, entry.inject)
    const data = entry.options.key === 'compaction' ? { kind: 'compaction-progress', status: 'running' }
      : { command: { outcome: null }, compaction: null }
    const props = { sessionId: 'thread', node: { id: 'job', data }, t: key => key }
    const label = 'message.compaction.running'
    stream = undefined
    selected = { ...second, enabled: false }
    assert.equal(render(props).props.t, props.t)
    assert.equal(stream, undefined, 'no status connection for disabled Codex mode')
    selected = { ...second, remoteCompact: false }
    assert.equal(render(props).props.t, props.t)
    assert.equal(stream, undefined, 'native compaction stays native')
    selected = second
    assert.equal(render(props).props.t, props.t)
    assert.equal(stream.url, 'codex-ws/state?sessionId=thread&provider=other&compaction=job')
    stream.onmessage({ data: 'true' })
    const row = render(props)
    assert.equal(row.type, entry.component)
    assert.equal(row.props.t(label), '远程压缩进行中...')
    assert.equal(row.props.t('message.compaction.completed'), 'message.compaction.completed')
    assert.equal(render({ ...props, sessionId: 'other' }).props.t, props.t)
    stream.onmessage({ data: 'false' })
    assert.equal(render(props).props.t, props.t)
    cleanup()
  }
})

test('provider saves merge independent rows, preserve failed edits and ignore older reads', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  let delayed
  const calls = []
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'codex-ws/state')
    if (!init) return ok([primary, second])
    const update = JSON.parse(init.body)
    calls.push(update)
    if (update.fast === 'fast') return { ok: false, status: 500 }
    if (update.provider === 'relay') return new Promise(resolve => { delayed = resolve })
    return ok([primary, { ...second, ...update }])
  }
  const store = createProviderStore()
  const unsub = store.subscribe(() => {})
  await tick()
  const first = store.save('relay', { fast: 'ultrafast' })
  await store.save('other', { transport: 'auto' })
  delayed(ok([{ ...primary, fast: 'ultrafast' }, second]))
  await first
  await assert.rejects(store.save('relay', { fast: 'fast' }))
  assert.deepEqual(calls, [
    { provider: 'relay', fast: 'ultrafast' }, { provider: 'other', transport: 'auto' }, { provider: 'relay', fast: 'fast' },
  ])
  assert.deepEqual(store.getSnapshot(), [{ ...primary, fast: 'ultrafast' }, { ...second, transport: 'auto' }])
  globalThis.fetch = () => new Promise(resolve => { delayed = resolve })
  const read = store.refresh()
  globalThis.fetch = async () => ok([second])
  await store.refresh()
  delayed(ok([primary]))
  await read
  assert.deepEqual(store.getSnapshot(), [second])
  unsub()
})
