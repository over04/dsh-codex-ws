import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'
import { createProviderStore } from '../src/client/adapter.ts'

const primary = { provider: 'relay', enabled: true, transport: 'websocket', fast: 'disabled', remoteCompact: false }
const second = { provider: 'other', enabled: true, transport: 'sse', fast: 'fast', remoteCompact: true }
const ok = providers => ({ ok: true, json: async () => ({ providers }) })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('installed client registers the provider card and a read-only status before the model', async () => {
  let plugin, dispose, selection = { provider: primary.provider, model: 'a/b' }
  const slots = new Map()
  const listeners = new Map()
  const off = []
  const listen = (name, cb) => { listeners.set(name, cb); return () => listeners.delete(name) }
  const directory = { getSnapshot: () => ({ current: selection }), subscribe: () => () => {} }
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: value => [value, () => {}],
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
    URLSearchParams, fetch: async () => ok([primary, second, { ...primary, provider: 'disabled', enabled: false }]),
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
    const badge = node.type(node.props)
    assert.equal(badge.type, 'span')
    assert.equal(badge.props.onClick, undefined)
    return badge.children[0]
  }
  assert.equal(label(), 'WS')
  selection = { provider: 'other', model: 'a/b' }
  assert.equal(label(), 'SSE')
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
  assert.equal(panel.children[1].props.role, 'switch')
  assert.equal(panel.children[1].props['aria-checked'], true)
  assert.equal(panel.children.slice(3).some(Boolean), false, 'no extra hint below the settings')
  const controls = panel.children[2]
  assert.deepEqual(controls.children.filter(Boolean).map(group => Array.from(group.children[1].children[0], b => b.children[0])), [
    ['WS 优先', 'WebSocket', 'SSE'], ['禁用', '启用'], ['禁用', 'Fast', 'Ultrafast'], ['禁用', '启用'], ['默认', '30 分钟', '12 小时'],
  ])
  const optionGroup = (provider, name) => view(provider).children[0].children[2].children.find(group => group?.props?.['aria-label'] === name)
  const selected = (provider, name, position) => optionGroup(provider, name).children[1].children[0][position].props['aria-pressed']
  assert.equal(selected('relay', '远程压缩', 0), true)
  assert.equal(selected('relay', '实时追加指令', 0), true)
  assert.equal(optionGroup('relay', '异步预压缩'), undefined)
  assert.equal(selected('other', '远程压缩', 1), true)
  assert.equal(selected('other', '异步预压缩', 0), true)
  assert.equal(optionGroup('other', '实时追加指令'), undefined)
  const postTurn = optionGroup('other', '轮末自动压缩')
  assert.equal(postTurn.props['aria-label'], '轮末自动压缩')
  assert.equal(postTurn.children[1].children[0][0].props['aria-pressed'], true)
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
