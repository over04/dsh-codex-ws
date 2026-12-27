// Run only through compat exec so the plugin and the fake provider stay in a disposable DSH profile.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { devices, webkit } from 'playwright-core'

const { DSH_CLI: cli, DSH_HOME: home, DSH_TEST_STORE: store } = process.env
assert.ok(cli && home && store, 'Run via dsh-plugin-tools compat exec')
const dir = join(home, 'demo')
await mkdir(dir, { recursive: true })
const root = fileURLToPath(new URL('..', import.meta.url))
const spec = process.env.DSH_PLUGIN_SPEC ?? root
const powerOnly = process.argv[3] === '--power'
const videoOnly = process.argv[2] === '--video'
const postOnly = process.argv[2] === '--post-turn'
const recoveryOnly = process.argv[2] === '--recovery'
const modelSettingsOnly = process.argv[2] === '--model-settings'
const streamOnly = process.argv[2] === '--stream'
const liveOnly = process.argv[2] === '--live' || recoveryOnly
const ordinarySteering = liveOnly && process.argv.includes('--busy-steering')
const compacted = Promise.withResolvers()
const completeSteering = Promise.withResolvers()
const videoLayout = powerOnly && process.argv.includes('--video')
const video = (videoOnly || videoLayout) && execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=5:d=4',
  '-codec:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1'])
const uploads = []
if (videoOnly) {
  const workspace = join(dir, 'deepseek-harness', 'default-workspace')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'clip.mp4'), video)
}
const skin = powerOnly && !process.argv[4]?.startsWith('--') ? process.argv[4] : undefined
const mainMenu = !!skin && process.argv[5] === '--menu'
const env = { ...process.env, DEMO_PROVIDER_KEY: 'offline-test-only' }
for (const plugin of [spec, skin].filter(Boolean)) {
  execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', plugin, '--store-dir', store, '--ignore-scripts'], { env, cwd: dir })
}
const { WebSocketServer } = createRequire(cli)('ws')
const sockets = new WebSocketServer({ noServer: true })
const requests = []
let allowWS = liveOnly || streamOnly
let handshakes = 0
let releaseFrame
function gatedReply(method, body, write, finish) {
  if (!streamOnly || !body.input.some(item => item.content?.some?.(p => p.text === 'Check streaming ' + method))) return false
  requests.push({ method, body })
  const id = 'gate-' + method
  const thinking = { id: 'r', type: 'reasoning', summary: [] }
  const answer = { id: 'm', type: 'message', role: 'assistant', content: [] }
  const summary = { type: 'response.reasoning_summary_text.delta', output_index: 0, item_id: 'r', summary_index: 0 }
  const text = { type: 'response.output_text.delta', output_index: 1, item_id: 'm', content_index: 0 }
  // No timers: the next frame cannot be sent until WebKit has painted its predecessor.
  function* send() {
    write({ type: 'response.created', response: { id } })
    write({ type: 'response.output_item.added', item: thinking, output_index: 0 })
    write({ ...summary, delta: method + ' preview' })
    yield
    write({ ...summary, delta: ' updated' })
    yield
    thinking.summary.push({ type: 'summary_text', text: method + ' preview updated' })
    write({ type: 'response.output_item.done', item: thinking, output_index: 0 })
    write({ type: 'response.output_item.added', item: answer, output_index: 1 })
    write({ ...text, delta: method + ' first' })
    yield
    write({ ...text, delta: ' second' })
    yield
    answer.content.push({ type: 'output_text', text: method + ' first second' })
    write({ type: 'response.output_item.done', item: answer, output_index: 1 })
    if (method === 'WS') write({ type: 'responsesapi.websocket_timing', timing_metrics: { response_id: id,
      critical_path: { scope: 'response', num_engine_calls: 1, engine_iapi_total_ms: 1100, sampling_and_stream_total_ms: 1000 } } })
    write({ type: 'response.completed', response: { id, status: 'completed', output: [thinking, answer],
      usage: { input_tokens: 100, output_tokens: 8 } } })
    finish?.()
  }
  const frames = send()
  releaseFrame = () => frames.next()
  releaseFrame()
  return true
}
function liveReply(ws, body) {
  const send = (...events) => events.forEach(e => ws.send(JSON.stringify(e)))
  const output = text => [{ type: 'message', role: 'assistant', id: 'msg', content: [{ type: 'output_text', text }] }]
  const answer = (id, text, tokens) => ({ type: 'response.completed', response: { id, status: 'completed',
    output: output(text), usage: { input_tokens: tokens, output_tokens: 8 } } })
  const name = Array.isArray(body.input) && body.input.flatMap(item => Array.isArray(item.content) ? item.content : [])
    .findLast(part => part.text?.startsWith('Live fixture:'))?.text
  if (body.type === 'response.steer') {
    const steer = { id: 'steer-ui', previous_response_id: 'orig-ui' }
    requests.push({ method: 'steer', body, ws })
    send({ type: 'response.steer.accepted', steer })
    const finish = () => send({ type: 'response.incomplete', response: { id: 'orig-ui', status: 'incomplete',
      output: output('First segment'), incomplete_details: { reason: 'steered' } } },
    { type: 'response.created', response: { id: 'next-ui' } }, answer('next-ui', 'Updated segment', 12000))
    if (ordinarySteering) void completeSteering.promise.then(finish)
    else finish()
  } else if (body.input.at(-1)?.type === 'compaction_trigger') {
    requests.push({ method: 'prepare', body, ws })
    send({ type: 'response.completed', response: { id: 'candidate', status: 'completed',
      output: [{ type: 'compaction', encrypted_content: 'live-checkpoint' }] } })
    compacted.resolve()
  } else if (name === 'Live fixture: seed') {
    send(answer('seed', 'Seed received', 89000))
  } else if (name === 'Live fixture: prepare') {
    requests.push({ method: 'foreground', body, ws })
    send({ type: 'response.created', response: { id: 'fg' } })
    // The foreground can complete only if the checkpoint ran in parallel.
    compacted.promise.then(() => send(answer('fg', 'Parallel reply', 109000)))
  } else if (name === 'Live fixture: steer') {
    requests.push({ method: 'open', body, ws })
    send({ type: 'response.created', response: { id: 'orig-ui' } },
      { type: 'response.output_text.delta', content_index: 0, output_index: 0, item_id: 'msg', delta: 'First segment' })
  } else if (name === 'Live fixture: replay') {
    requests.push({ method: 'replay', body, ws })
    send(answer('replay', 'Replay complete', 12500))
  } else if (name === 'Live fixture: disconnect') {
    requests.push({ method: 'disconnect', body, ws })
    if (requests.filter(r => r.method === 'disconnect').length === 1) {
      send({ type: 'response.created', response: { id: 'lost' } },
        { type: 'response.output_text.delta', output_index: 0, item_id: 'abandoned', delta: 'Discarded partial text' },
        { type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', call_id: 'lost-call', name: 'lost_tool', arguments: '{' } })
      ws.close(1011, 'stream interrupted')
    } else send(answer('recovered', 'Recovered after WS loss', 120))
  } else ws.send(reply('WS', body))
}
const hasTool = (body, type) => !!body.tools?.some(tool => tool.type === type) ||
  (Array.isArray(body.input) && body.input.some(item => item.type === 'additional_tools' && item.tools?.some(tool => tool.type === type)))
const reply = (method, body) => {
  requests.push({ method, body })
  if (postOnly && body.input.at(-1)?.type === 'compaction_trigger') {
    compacted.resolve(body)
    return JSON.stringify({ type: 'response.completed', response: { id: 'post', status: 'completed',
      output: [{ type: 'compaction', encrypted_content: 'post-turn-checkpoint' }] } })
  }
  if (postOnly && hasTool(body, 'clock')) {
    return JSON.stringify({ type: 'error', status: 400, error: { message: 'Unsupported tool type: clock' } })
  }
  const output = [{ type: 'message', role: 'assistant', id: 'msg', content: [{ type: 'output_text', text: 'Local ' + method + ' reply' }] }]
  if (videoOnly && body.generate !== false) {
    output[0].content[0].text += ' at 00:01'
    output.unshift({ type: 'video_read_call', execution: 'server', start_seconds: 1, end_seconds: 3, id: 'vrc1', call_id: 'call1', status: 'completed' })
  }
  const usage = postOnly && body.reasoning?.effort === 'disabled' ? { input_tokens: 90000, output_tokens: 12 } : undefined
  return JSON.stringify({ type: 'response.completed', response: { id: 'res_' + requests.length, status: 'completed', output, usage } })
}
const relay = createServer(async (req, res) => {
  if (video && req.method === 'POST' && req.url === '/v1/files') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    uploads.push(Buffer.concat(chunks))
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'file-video' }))
  }
  if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
  let body = ''
  for await (const chunk of req) body += chunk
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const parsed = JSON.parse(body)
  if (gatedReply('SSE', parsed, event => res.write('data: ' + JSON.stringify(event) + '\n\n'), () => res.end())) return
  res.end('data: ' + reply('SSE', parsed) + '\n\n')
})
relay.on('upgrade', (req, socket, head) => {
  handshakes++
  if (!allowWS) return socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\n\r\n')
  sockets.handleUpgrade(req, socket, head, ws => ws.on('message', frame => {
    const body = JSON.parse(frame)
    if (gatedReply('WS', body, event => ws.send(JSON.stringify(event)))) return
    if (liveOnly) liveReply(ws, body)
    else ws.send(reply('WS', body))
  }))
})
relay.listen(0, '127.0.0.1')
await once(relay, 'listening')
const patch = join(dir, 'demo.patch.yml')
await writeFile(patch, `- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(dir)}
- id: agent-default-model
  config:
    provider: demo-relay
    model: custom-model
${mainMenu ? `- id: llm-deepseek
  config:
    apiKeyEnv: DEMO_PROVIDER_KEY
    baseURL: http://127.0.0.1:${relay.address().port}/v1
` : ''}- id: llm-pi-ai
  config:
    providers:
      demo-relay:
        api: openai-responses
        models:
          - id: custom-model
            name: ${mainMenu ? 'gpt-6.3-astra' : powerOnly ? 'gpt-6.2-sol' : 'Custom Model'}
            contextWindow: 128000
            maxTokens: 1024
            reasoningEfforts: { low: low, medium: medium, high: high, xhigh: xhigh, max: max }
          - id: second-model
            name: Second Model
            contextWindow: 128000
            maxTokens: 1024
        apiKeyEnv: DEMO_PROVIDER_KEY
        baseURL: http://127.0.0.1:${relay.address().port}/v1
      completions-relay:
        api: openai-completions
        models:
          - id: other-model
            name: Other Model
            contextWindow: 128000
            maxTokens: 1024
        apiKeyEnv: DEMO_PROVIDER_KEY
        baseURL: http://127.0.0.1:${relay.address().port}/v1
- id: session-telemetry-otel
  disabled: true
- id: session-log-deepseek
  config:
    enabled: false
`)
const server = spawn(process.execPath, [cli, 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], { env, cwd: dir })
const exited = once(server, 'exit')
const address = new Promise((resolve, reject) => {
  let log = ''
  const timer = setTimeout(() => reject(Error('DSH Web startup timeout')), 30000)
  server.once('exit', () => { clearTimeout(timer); reject(Error('DSH Web stopped: ' + log.replace(/token=[\w-]+/g,'token=[redacted]').slice(-1300))) })
  for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => {
    log = (log + chunk).slice(-65536)
    const url = log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+/)?.[0]
    if (url) { clearTimeout(timer); resolve(url) }
  })
})
let browser
try {
  const url = await address
  browser = await webkit.launch()
  const mobile = process.argv.includes('--mobile')
  const viewports = ordinarySteering || (skin && !videoLayout) ? [mobile ? 'mobile' : 'desktop']
    : postOnly || liveOnly || streamOnly ? ['desktop'] : ['desktop', 'mobile']
  for (const mode of viewports) {
    const page = await browser.newPage({
      ...(mode === 'mobile' ? devices['iPhone 13'] : { viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 }),
      locale: 'zh-CN', colorScheme: 'light',
    })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    if (videoOnly || modelSettingsOnly) page.on('console', m => { if (/slot entry crashed|codex-ws:/.test(m.text())) errors.push(m.text().slice(0, 200)) })
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    const welcome = page.getByRole('button', { name: /^(继续|Continue|下一步)$/ })
    const input = page.locator('[data-composer-input]:visible').first()
    const card = page.locator('[data-composer-card]:visible').first()
    const badge = card.locator('.dsh-codex-ws-status')
    const button = name => page.getByRole('button', { name, exact: true })
    const settings = page.getByRole('dialog', { name: '设置' })
    const panel = settings.locator('.dsh-codex-ws')
    const click = async target => mode === 'mobile' ? target.tap() : target.click()
    const advanced = settings.getByText(/^(高级设置|自定义设置)$/).first()
    const toggle = panel.getByRole('switch', { name: 'Codex 模式' })
    const modelTrigger = card.getByRole('button', { name: /Custom Model/ })
    const menuToggle = page.getByRole('switch', { name: 'Persistent', exact: true })
    const effort = page.locator('.cw-power:visible').getByRole('slider', { name: '推理等级' })
    const modelOption = number => settings.getByRole('button', { name: '模型选项 ' + number, exact: true })
    // Command-line patch rows can be inherited rather than editable. Populate the
    // draft through the real editor in that case, using the same two catalog IDs.
    const expandModel = async number => {
      const add = settings.getByRole('button', { name: '添加模型', exact: true })
      if (!await add.isVisible()) await click(settings.getByText('模型', { exact: true }).last())
      const addRow = !await modelOption(number).count()
      if (addRow) await click(add)
      if (await modelOption(number).getAttribute('aria-expanded') !== 'true') await click(modelOption(number))
      if (addRow) await settings.getByRole('textbox', { name: '模型 ID ' + number, exact: true })
        .fill(number === 1 ? 'custom-model' : 'second-model')
    }
    const permitted = settings.getByRole('switch', { name: 'Persistent 模式', exact: true })
    const permission = async enabled => {
      await click(permitted.first())
      await settings.getByRole('switch', { name: 'Persistent 模式', exact: true, checked: enabled, disabled: false }).first().waitFor()
      assert.equal(await permitted.first().getAttribute('aria-checked'), String(enabled))
    }
    const choose = async enabled => {
      await click(modelTrigger)
      const switchFor = checked => page.getByRole('switch', { name: 'Persistent', exact: true, checked, disabled: false })
      await switchFor(!enabled).waitFor()
      const slider = page.locator('.cw-power:visible').getByRole('slider')
      if (enabled) assert.ok(await slider.isEnabled())
      await click(menuToggle)
      await switchFor(enabled).waitFor()
      assert.ok(await slider.isEnabled())
      // The expanded touch target extends outside the switch by design.
      assert.ok(await menuToggle.evaluate(node => {
        const icon = node.querySelector('svg').getBoundingClientRect(), box = node.getBoundingClientRect()
        return icon.width > 0 && icon.left >= box.left && icon.right <= box.right
      }))
      if (enabled) await save(menuToggle.locator('xpath=ancestor::*[@role="menu"][1]'), 'persistent-menu')
      await click(modelTrigger)
      await menuToggle.waitFor({ state: 'hidden' })
      await badge.getByLabel('Persistent').waitFor({ state: enabled ? 'visible' : 'hidden' })
    }
    const setMode = async enabled => {
      await click(toggle)
      await panel.getByRole('switch', { checked: enabled, disabled: false }).waitFor()
      await panel.locator('.choices').waitFor({ state: enabled ? 'visible' : 'detached' })
    }
    const expand = async () => {
      await advanced.waitFor()
      assert.equal(await panel.isVisible(), false, 'controls start inside the collapsed native section')
      await click(advanced)
      await toggle.waitFor()
      assert.equal(await panel.locator('.title').textContent(), 'Codex 模式')
      assert.ok(await panel.evaluate(node => !!node.closest('section[aria-label="高级设置"], details[open]')))
      assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
    }
    const openSettings = async () => {
      if (mode === 'mobile') await click(page.locator('[data-sidebar-opener]:visible'))
      await click(button('账号菜单'))
      await click(page.getByText('设置', { exact: true }).first())
      await click(settings.getByText('模型', { exact: true }).first())
      const edit = settings.getByRole('button', { name: /编辑 demo-relay/ })
      await edit.waitFor()
      assert.equal(await panel.isVisible(), false, 'keep the provider list free of controls')
      await click(edit)
      await expand()
      assert.equal(await panel.count(), 1)
      const other = settings.getByRole('listitem').filter({ hasText: 'completions-relay' })
      await other.waitFor()
      assert.equal(await other.locator('.dsh-codex-ws').count(), 0)
    }
    const closeSettings = async () => {
      await click(settings.getByRole('button', { name: '关闭', exact: true }))
      await settings.waitFor({ state: 'hidden' })
      if (mode === 'mobile') {
        const sidebar = page.getByRole('dialog', { name: '导航' })
        if (await sidebar.isVisible()) await click(sidebar.locator('[data-sidebar-toggle]'))
        await sidebar.waitFor({ state: 'hidden' })
      }
    }
    const section = name => panel.getByRole('group', { name, exact: true })
    const scope = name => ['启用', '禁用'].includes(name) ? section('远程压缩') : panel
    const selected = name => scope(name).getByRole('button', { name, exact: true, pressed: true }).waitFor()
    const change = async name => {
      await click(scope(name).getByRole('button', { name, exact: true }))
      await selected(name)
    }
    const save = async (target, name) => {
      const output = modelSettingsOnly ? process.argv[3] : process.argv[2]
      if (!output || postOnly) return
      await target.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await target.screenshot({ path: join(output, mode + '-' + name + '.png'), animations: 'disabled' })
    }
    const status = async text => {
      await badge.filter({ hasText: new RegExp('^' + text + '∞?$') }).waitFor()
      assert.equal(await badge.evaluate(el => el.closest('button') === null), true)
      const model = card.getByRole('button', { name: /Custom Model/ })
      const rect = await badge.boundingBox()
      assert.ok(rect.x + rect.width <= (await model.boundingBox()).x + 1)
    }
    try {
      // The welcome dialog may arrive after the composer becomes visible.
      await input.waitFor()
      // Accept it before navigation: acceptance can reset the settings dialog.
      if (await welcome.waitFor({ timeout: 2500 }).then(() => true, () => false)) {
        await welcome.click()
        await welcome.waitFor({ state: 'hidden' })
      } else await page.addLocatorHandler(welcome, () => welcome.click(), { times: 1 })
      if (streamOnly) {
        for (const method of ['SSE', 'WS']) {
          await openSettings()
          if (method === 'SSE') await setMode(true)
          else await change('WebSocket')
          await closeSettings()
          await status(method)
          await input.fill('Check streaming ' + method)
          // DSH keeps the reasoning section collapsed until the reader opens it.
          const thinking = button('思考')
          const prior = await thinking.count()
          await click(button('发送消息'))
          await click(thinking.nth(prior))
          for (const part of ['preview', 'preview updated', 'first', 'first second']) {
            await page.getByText(method + ' ' + part, { exact: true }).first().waitFor()
            assert.equal(releaseFrame().done, part === 'first second')
          }
          await page.locator('.dsh-codex-ws-status[title*="全程平均"]').waitFor()
          const title = await badge.getAttribute('title')
          assert.match(title, /首个输出/)
          if (method === 'WS') assert.match(title, /引擎生成 8[.]0 tok/)
          else assert.doesNotMatch(title, /引擎生成/)
          const samples = requests.filter(r => r.method === method && r.body.input.some(i => i.content?.some?.(p => p.text === 'Check streaming ' + method)))
          assert.equal(samples.length, 1)
          assert.equal(samples[0].body.stream, true)
          console.log(method, 'reasoning and text each painted twice before completion; timing and request count passed')
        }
        assert.deepEqual(errors, [])
        continue
      }
      if (liveOnly) {
        if (ordinarySteering) {
          if (mode === 'mobile') await click(page.locator('[data-sidebar-opener]:visible'))
          await click(button('账号菜单'))
          await click(page.getByText('设置', { exact: true }).first())
          const title = settings.getByText('繁忙时的发送行为', { exact: true })
          if (!await title.isVisible()) await click(settings.getByText('常规', { exact: true }).first())
          const row = title.locator('../..')
          await click(row.getByRole('button', { name: '排队发送', exact: true }))
          await click(page.getByText('插话发送', { exact: true }).first())
          await row.getByRole('button', { name: '插话发送', exact: true }).waitFor()
          await closeSettings()
        }
        await page.evaluate(async () => {
          const result = await fetch('codex-ws/state', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'demo-relay', enabled: true, transport: 'websocket', remoteCompact: true,
              asyncCompact: true, postTurnCompactPercent: 80, steering: true }) })
          if (!result.ok) throw Error('Live fixture rejected')
          window.dispatchEvent(new Event('focus'))
        })
        await status('WS')
        const ask = async (task, result) => {
          await input.fill('Live fixture: ' + task)
          await click(button('发送消息'))
          await page.locator('p').filter({ hasText: result }).first().waitFor()
        }
        if (recoveryOnly) {
          await ask('disconnect', 'Recovered after WS loss')
          const attempts = requests.filter(r => r.method === 'disconnect')
          assert.equal(attempts.length, 2)
          assert.notEqual(attempts[0].ws, attempts[1].ws)
          assert.equal(attempts[1].body.previous_response_id, undefined)
          assert.doesNotMatch(JSON.stringify(attempts[1].body.input), /Discarded partial text|lost-call|lost_tool/)
          await ask('replay', 'Replay complete')
          const next = requests.find(r => r.method === 'replay').body
          assert.doesNotMatch(JSON.stringify(next.input), /Discarded partial text|lost-call|lost_tool/)
          assert.ok(next.previous_response_id === 'recovered' || JSON.stringify(next.input).includes('Recovered after WS loss'))
          assert.deepEqual(errors, [])
          console.log('Real Web session: interrupted text and unfinished tool discarded, WS retry and clean subsequent history passed')
          continue
        }
        await ask('seed', 'Seed received')
        await ask('prepare', 'Parallel reply')
        await page.getByRole('button', { name: /上下文已压缩/ }).waitFor()
        const frame = method => requests.find(r => r.method === method)
        assert.equal(requests.filter(r => r.method === 'prepare').length, 1)
        assert.notEqual(frame('foreground').ws, frame('prepare').ws)
        assert.equal(frame('foreground').body.prompt_cache_key, frame('prepare').body.prompt_cache_key)
        await ask('steer', 'First segment')
        assert.ok(frame('open').body.input.some(item => item.encrypted_content === 'live-checkpoint'))
        let steeringSession
        if (ordinarySteering) {
          steeringSession = await page.locator('[data-conversation-content][data-conversation-session]:visible').first()
            .getAttribute('data-conversation-session')
          assert.ok(steeringSession)
          await page.evaluate(id => {
            const bridge = window[Symbol.for('dsh.codex-ws.steering.v1')]
            window.releaseFixtureSteeringBridge = bridge.subscribe(id, () => {})
          }, steeringSession)
          await page.waitForFunction(id => window[Symbol.for('dsh.codex-ws.steering.v1')].getSnapshot(id)?.active, steeringSession)
        }
        await input.fill('Apply this now')
        if (ordinarySteering && mode === 'mobile') await click(card.getByRole('button', { name: /^(发送消息|插话发送)$/ }))
        else await input.press('Enter')
        // With busy sends configured as steer, neither ordinary submission needs a second action.
        if (!ordinarySteering) await click(button('插话发送'))
        else {
          await page.waitForFunction(id => window[Symbol.for('dsh.codex-ws.steering.v1')].getSnapshot(id)?.items
            .some(item => item.kind === 'realtime' && item.requestId && item.messageId), steeringSession)
          assert.equal(requests.filter(r => r.method === 'steer').length, 1)
          completeSteering.resolve()
        }
        await page.locator('p').filter({ hasText: 'Updated segment' }).first().waitFor()
        assert.equal(frame('steer').ws, frame('open').ws)
        assert.deepEqual(frame('steer').body, { type: 'response.steer', input: 'Apply this now', previous_response_id: 'orig-ui' })
        await ask('replay', 'Replay complete')
        assert.equal(JSON.stringify(frame('replay').body.input).split('Apply this now').length, 2)
        assert.equal(requests.filter(r => r.method === 'steer').length, 1)
        assert.equal(requests.filter(r => r.method === 'prepare').length, 1, 'old usage must not trigger another speculative request')
        assert.deepEqual(errors, [])
        if (ordinarySteering) await page.evaluate(() => window.releaseFixtureSteeringBridge())
        console.log(`Web session (${mode}): parallel WS checkpoint, post-turn adoption, steer and single replay passed`)
        continue
      }
      if (postOnly) {
        await page.evaluate(async () => {
          for (const patch of [{ enabled: true, transport: 'sse', remoteCompact: true, postTurnCompactPercent: 65 },
            { model: 'custom-model', allowPersistent: true }]) {
            const response = await fetch('codex-ws/state', { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ provider: 'demo-relay', ...patch }) })
            if (!response.ok) throw Error('Post-turn fixture rejected')
          }
          window.dispatchEvent(new Event('focus'))
        })
        await status('SSE')
        const messages = page.locator('p').filter({ hasText: /^Local SSE reply$/ })
        await input.fill('Set up the previous turn.')
        await click(button('发送消息'))
        await messages.first().waitFor()
        await choose(true)
        await input.fill('Exercise the clock compatibility path.')
        await click(button('发送消息'))
        await messages.nth(1).waitFor()
        const body = await Promise.race([compacted.promise, new Promise((_, reject) => {
          setTimeout(() => reject(Error('no idle compaction')), 6000).unref()
        })])
        assert.equal(JSON.parse(body.client_metadata['x-codex-turn-metadata']).compaction.phase, 'post_turn')
        assert.equal(body.reasoning.effort, 'disabled')
        assert.equal(requests.filter(r => hasTool(r.body, 'clock')).length, 1)
        await page.getByRole('button', { name: /上下文已压缩/ }).waitFor()
        await choose(false)
        await input.fill('Verify the persisted window.')
        await click(button('发送消息'))
        await messages.nth(2).waitFor()
        const next = requests.find(r => r.body.input.some(item => item.content?.some?.(p => p.text === 'Verify the persisted window.')))
        assert.ok(next?.body.input.some(item => item.encrypted_content === 'post-turn-checkpoint'), 'missing idle checkpoint')
        assert.doesNotMatch(JSON.stringify(next.body.input), /<persistent_mode>/)
        assert.deepEqual(errors, [])
        console.log('Real Web session: unsupported clock recovered, post-turn checkpoint reused')
        continue
      }
      if (videoOnly) {
        await openSettings()
        if (await toggle.getAttribute('aria-checked') !== 'true') await setMode(true)
        await change('SSE')
        await expandModel(1)
        const videoInput = settings.getByRole('checkbox', { name: '视频', exact: true })
        await videoInput.waitFor()
        const changeVideo = async () => {
          const response = page.waitForResponse(r => r.url().endsWith('/codex-ws/state') && r.request().method() === 'POST' && r.ok())
          await click(videoInput.locator('..'))
          await response
        }
        if (await videoInput.isChecked()) await changeVideo()
        await closeSettings()
        const upload = { name: 'clip.mp4', mimeType: 'video/mp4', buffer: video }
        await card.locator('input[type=file]').first().setInputFiles(upload)
        const playable = card.locator('.cw-video')
        await playable.waitFor()
        assert.doesNotMatch(await card.innerText(), /可分析画面|仅作为普通文件发送/)
        await input.fill('check video')
        await click(button('发送消息'))
        await page.getByText('当前模型不支持视频，请切换支持视频的模型', { exact: true }).waitFor()
        assert.match(await input.innerText(), /check video/)
        assert.equal(await playable.count(), 1)
        const count = uploads.length
        await openSettings()
        await expandModel(1)
        await changeVideo()
        await closeSettings()
        await click(playable)
        await page.locator('dialog.cw-player[open]').waitFor()
        await click(page.locator('dialog.cw-player button'))
        await click(button('发送消息'))
        // The title generator can receive the same fixture text before the actual video reply.
        await page.locator('p').filter({ hasText: /^Local SSE reply at 00:01$/ }).last().waitFor()
        assert.equal(uploads.length, count + 1)
        assert.ok(uploads.at(-1).includes(video))
        const sent = requests.findLast(r => hasTool(r.body, 'video_read'))
        assert.ok(sent?.body.input.some(m => m.content?.some(c => c.type === 'input_video_reference' && c.file_id === 'file-video')))
        const history = page.locator('[data-message-attachments] .cw-video').last()
        await history.waitFor()
        const media = await history.locator('video').getAttribute('src')
        assert.ok(media?.includes('codex-ws/video?'))
        const range = await page.request.get(new URL(media, page.url()).href, { headers: { range: 'bytes=0-9' } })
        assert.equal(range.status(), 206)
        assert.deepEqual(await range.body(), video.subarray(0, 10))
        const reads = page.locator('details.cw-video-reads').last()
        await reads.waitFor()
        await click(reads.locator('summary'))
        assert.equal(await reads.getByRole('button').innerText(), '00:01 – 00:03')
        const seek = page.locator('button.cw-seek').last()
        await click(seek)
        await page.locator('dialog.cw-player[open]').waitFor()
        await page.waitForFunction(() => document.querySelector('dialog.cw-player video')?.currentTime >= 0.9)
        await click(page.locator('dialog.cw-player button'))
        if (mode === 'desktop') {
          allowWS = true
          await openSettings()
          await change('WebSocket')
          await closeSettings()
          await input.fill('watch that again')
          await input.press('Enter')
          await page.locator('p').getByText('Local WS reply at 00:01', { exact: true }).last().waitFor()
          assert.equal(uploads.length, count + 1)
          assert.ok(requests.some(r => r.method === 'WS' && r.body.input.some(m => m.content?.some(c => c.file_id === 'file-video'))))
          await page.reload({ waitUntil: 'domcontentloaded' })
          await history.waitFor()
          await page.waitForFunction(() => document.querySelector('[data-message-attachments] .cw-video video')?.duration > 0)
          await reads.waitFor()
          await input.click()
          await page.keyboard.type('@clip')
          await page.locator('[data-trigger-menu]').waitFor()
          await click(page.locator('[data-trigger-menu] [role=option]').filter({ hasText: 'clip.mp4' }).first())
          await click(card.getByRole('button', { name: /作为视频分析/ }))
          await playable.waitFor()
          assert.equal(await playable.getAttribute('title'), 'clip.mp4')
          console.log('Workspace reference: native @ picker and readBytes produced the playable attachment')
          for (const method of ['paste', 'drop']) {
            await input.evaluate((target, { method, base64 }) => {
              const transfer = new DataTransfer()
              const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
              transfer.items.add(new File([bytes], method + '.mp4', { type: 'video/mp4' }))
              const event = new Event(method, { bubbles: true, cancelable: true })
              Object.defineProperty(event, method === 'paste' ? 'clipboardData' : 'dataTransfer', { value: transfer })
              target.dispatchEvent(event)
            }, { method, base64: video.toString('base64') })
            await card.getByRole('button', { name: '播放 ' + method + '.mp4' }).waitFor()
          }
          assert.equal(await playable.count(), 3)
        }
        assert.deepEqual(errors, [])
        console.log(mode, 'video checkbox, guard, draft, upload and playback passed')
        continue
      }
      if (powerOnly) {
        const trigger = skin ? page.locator('.dsh-claude-effort-btn:visible').first() : card.getByRole('button', { name: /gpt-6.2-sol/ })
        const picker = page.locator('.cw-power:visible').first()
        const range = picker.getByRole('slider')
        const infinity = picker.getByRole('switch', { name: 'Persistent' })
        const surface = picker.locator(skin ? 'xpath=ancestor::*[contains(@class,"dsh-claude-effort-popover")][1]' : 'xpath=ancestor::*[@role="menu"][1]')
        const ready = () => picker.getByRole('slider', { disabled: false }).waitFor()
        // The Claude popover is positioned relative to the model seat. Sample
        // frames during selection too: a jump can be gone by the time it saves.
        const watchTheme = async () => {
          if (!skin) return async () => {}
          const monitor = await picker.evaluateHandle(async panel => {
            const popup = panel.closest('.dsh-claude-popover-card')
            await Promise.allSettled(popup.getAnimations().map(animation => animation.finished))
            const nodes = [popup, panel.querySelector('.cw-rail'), document.querySelector('.dsh-claude-model-btn'),
              document.querySelector('.dsh-claude-effort-btn'), document.querySelector('.dsh-codex-ws-status')].filter(Boolean)
            const bounds = node => {
              const { x, y, width, height } = node.getBoundingClientRect()
              return [x, y, width, height].map(Math.round).join(',')
            }
            const initial = nodes.map(bounds)
            // Re-query replaced rows. In between frames Claude measures the list
            // while the newly created tooltip roots are still empty.
            const list = panel.dataset.surface === 'inline' && popup.querySelector('.dsh-claude-popover-body')
            const rowBoxes = () => [...list.querySelectorAll('.dsh-claude-model-option')].map(bounds).join(';')
            const before = list && rowBoxes()
            let frame, failure, rebuilds = 0
            const check = () => {
              if (list && rowBoxes() !== before) failure ??= `model rows: ${before} → ${rowBoxes()}`
              if (document.activeElement === panel) failure ??= 'focus jumped from control to popup'
              nodes.forEach((node, i) => {
                const box = bounds(node)
                if (box !== initial[i]) failure ??= `${node.className}: ${initial[i]} → ${box}`
              })
            }
            const observer = new MutationObserver(records => {
              if (records.some(record => record.target === list)) rebuilds++
              check()
            })
            if (list) observer.observe(list, { childList: true, subtree: true })
            const sample = () => { check(); frame = requestAnimationFrame(sample) }
            sample()
            return () => {
              observer.disconnect()
              cancelAnimationFrame(frame)
              return { failure, rebuilds, before, menu: initial[0], rail: initial[1] }
            }
          })
          return async () => {
            const result = await monitor.evaluate(async stop => {
              await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
              return stop()
            })
            await monitor.dispose()
            assert.equal(result.failure, undefined)
            if (mainMenu) console.log(mode, 'Claude model menu: steady rows and slider', result)
          }
        }
        const drag = async (from, to, persistent) => {
          const track = await range.boundingBox()
          const x = f => track.x + 13 + (track.width - 26) * f
          const y = track.y + track.height / 2
          await page.mouse.move(from, y)
          await page.mouse.down()
          await page.mouse.move(x(.375), y, { steps: 8 })
          const knob = await picker.locator('.cw-knob').boundingBox()
          assert.ok(Math.abs(knob.x + knob.width / 2 - x(.375)) < 2, 'thumb follows pointer between stops')
          if (persistent) assert.equal(await infinity.getAttribute('aria-checked'), 'true', 'preview does not commit')
          await page.mouse.move(x(to), y)
          await page.mouse.up()
        }
        if (mode === 'desktop' && !mainMenu) {
          await click(trigger)
          assert.equal(await picker.count(), 0, 'without Codex the native menu is untouched')
          await click(input)
          await page.evaluate(async () => {
            await fetch('codex-ws/state', { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ provider: 'demo-relay', enabled: true }) })
            window.dispatchEvent(new Event('focus'))
          })
          await badge.waitFor()
          await click(trigger)
          await ready()
          assert.equal(await infinity.count(), 0)
          assert.equal(await badge.count(), 1)
          const checkOrdinary = await watchTheme()
          await range.press('End')
          await picker.getByText('Max', { exact: true }).waitFor()
          await ready()
          const track = await range.boundingBox()
          await drag(track.x + track.width - 13, .5, false)
          await picker.getByText('高', { exact: true }).waitFor()
          await ready()
          await save(surface, 'ordinary')
          await checkOrdinary()
          await click(input)
          await picker.waitFor({ state: 'hidden' })
        }
        await page.evaluate(async () => {
          for (const patch of [{ enabled: true }, { model: 'custom-model', allowPersistent: true },
            { model: 'custom-model', allowVideo: true }]) {
            const response = await fetch('codex-ws/state', { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ provider: 'demo-relay', ...patch }) })
            if (!response.ok) throw Error('Could not prepare the power-picker fixture')
          }
          window.dispatchEvent(new Event('focus'))
        })
        await badge.waitFor()
        if (videoLayout) {
          await card.locator('input[type=file]').first().setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: video })
          await card.locator('.cw-video').waitFor()
          await input.fill('1. 检查视频与正文的间距。\n2. 试一下推理设置。')
          await save(card, 'video-draft')
          const frame = await card.locator('.cw-video').evaluate(button => {
            const box = button.parentElement.getBoundingClientRect()
            const card = button.closest('[data-composer-card]')
            const editor = card.querySelector('[data-composer-input]').getBoundingClientRect()
            return { top: box.top - card.getBoundingClientRect().top, gap: editor.top - box.bottom }
          })
          console.log(mode, 'video draft spacing', frame)
          assert.ok(frame.top <= 20 && frame.gap >= 0 && frame.gap <= 18, JSON.stringify(frame))
        }
        if (mainMenu) {
          const menu = page.locator('.dsh-claude-model-popover[data-dsh-claude-model-owner="composer"][data-open=true]:not(.dsh-claude-model-popover-sub)')
          await click(card.locator('.dsh-claude-model-btn'))
          await menu.locator('.cw-power[data-surface=inline]').waitFor()
          await menu.locator('[data-dsh-claude-rate-badge] .dsh-claude-peakrate').nth(1).waitFor()
          await ready()
          const checkMenu = await watchTheme()
          const box = await range.boundingBox()
          for (const [fraction, label] of [[1, 'Max'], [.25, '中'], [.75, '极高']]) {
            const position = { x: 13 + (box.width - 26) * fraction, y: box.height / 2 }
            if (mode === 'mobile') await range.tap({ position })
            else await range.click({ position })
            await picker.getByText(label, { exact: true }).waitFor()
            await ready()
          }
          if (mode === 'desktop') {
            await drag(box.x + 13 + (box.width - 26) * .75, .5, false)
            await picker.getByText('高', { exact: true }).waitFor()
            await ready()
          }
          await checkMenu()
          if (mode === 'desktop') assert.ok(await range.evaluate(node => node === document.activeElement))
          await save(menu, 'model-menu')
          assert.deepEqual(errors, [])
          continue
        }
        await click(trigger)
        await infinity.waitFor()
        const levels = picker.locator('.cw-point')
        assert.equal(await picker.getAttribute('data-surface'), skin ? 'effort' : 'native')
        assert.equal(await levels.count(), 5)
        await ready()
        const modelLabel = picker.locator('.cw-model')
        const displayName = await modelLabel.textContent()
        const checkPersistent = await watchTheme()
        const rect = await range.boundingBox()
        const stop = fraction => ({ x: 13 + (rect.width - 26) * fraction, y: rect.height / 2 })
        if (mode === 'mobile') await range.tap({ position: stop(.75) })
        else await range.click({ position: stop(.75) })
        await picker.getByText('极高', { exact: true }).waitFor()
        await ready()
        await save(surface, 'effort')
        if (mode === 'desktop') {
          const orb = await infinity.boundingBox()
          const y = rect.y + rect.height / 2
          await page.mouse.move(rect.x + stop(.75).x, y)
          await page.mouse.down()
          await page.mouse.move(orb.x + orb.width / 2, y, { steps: 8 })
          await picker.locator('.cw-charge').waitFor()
          assert.equal(await infinity.getAttribute('aria-checked'), 'false')
          assert.equal(await modelLabel.textContent(), displayName)
          await save(surface, 'hold')
          await picker.getByRole('switch', { checked: true, disabled: false }).waitFor()
          await page.mouse.up()
        } else {
          assert.ok(rect.height >= 44 && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width)
          await click(infinity)
        }
        await picker.getByText('Persistent', { exact: true }).waitFor()
        await ready()
        assert.equal(await modelLabel.textContent(), displayName)
        assert.ok(await picker.locator('.cw-star').count() >= 20)
        assert.ok(await picker.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
        await save(surface, 'persistent')
        if (mode === 'mobile') {
          await range.tap({ position: stop(.25) })
        } else {
          const orb = await infinity.boundingBox()
          await drag(orb.x + orb.width / 2, .25, true)
        }
        await picker.getByRole('switch', { checked: false, disabled: false }).waitFor()
        await picker.getByText('中', { exact: true }).waitFor()
        await badge.getByLabel('Persistent').waitFor({ state: 'hidden' })
        if (mode === 'desktop') {
          await page.mouse.wheel(0, -100)
          await picker.getByText('高', { exact: true }).waitFor()
          await picker.locator('.cw-row:not([style*="--cw-drag"])').waitFor()
          await ready()
        }
        await click(infinity)
        await picker.getByRole('switch', { checked: true, disabled: false }).waitFor()
        await click(infinity)
        const restored = mode === 'desktop' ? '高' : '中'
        await picker.getByText(restored, { exact: true }).waitFor()
        await click(picker.locator('.cw-reset'))
        await ready()
        assert.notEqual(await range.getAttribute('aria-valuetext'), restored)
        await checkPersistent()
        await click(picker.locator('.cw-model'))
        if (skin) await page.locator('.dsh-claude-model-popover[data-open=true]').first().waitFor()
        else if (mode === 'desktop') await page.getByRole('menuitemradio', { name: /Second Model/ }).waitFor()
        else {
          const second = page.getByRole('menuitemradio', { name: /Second Model/ })
          await click(second)
          await second.waitFor({ state: 'hidden' })
          await click(card.getByRole('button', { name: /Second Model/, expanded: false, disabled: false }))
          await picker.locator('.cw-lock').waitFor()
          assert.equal(await infinity.count(), 0)
        }
        if (skin) {
          const inline = page.locator('.dsh-claude-model-popover[data-open=true] .cw-power')
          await inline.waitFor()
          const checkMenu = await watchTheme()
          await inline.getByRole('slider').press('End')
          await inline.getByText('Max', { exact: true }).waitFor()
          await inline.getByRole('slider', { disabled: false }).waitFor()
          await checkMenu()
        }
        if (videoLayout && mode === 'desktop') {
          await click(input)
          await input.press('Enter')
          const history = page.locator('[data-message-attachments] .cw-video').last()
          await history.waitFor()
          await save(history.locator('xpath=ancestor::*[@data-chat-node-key][1]'), 'video-history')
        }
        assert.deepEqual(errors, [])
        console.log(mode, skin ? 'Claude' : 'DSH', 'ordinary model, Persistent slide back, restore and navigation passed')
        continue
      }
      assert.equal(await badge.count(), 0)
      assert.equal(await card.locator('.dsh-codex-ws-btn').count(), 0)
      await openSettings()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      assert.equal(await panel.locator('.choices').count(), 0)
      await save(panel, 'mode-off')
      await expandModel(1)
      assert.equal(await permitted.count(), 0)
      const modelPanel = settings.locator('.dsh-codex-settings')
      assert.equal(await modelPanel.count(), 0)
      await setMode(true)
      const resetChannel = panel.getByRole('button', { name: '恢复渠道默认', exact: true })
      const resetModel = modelPanel.getByRole('button', { name: '恢复模型默认', exact: true })
      const control = name => modelPanel.getByRole('combobox', { name, exact: true, disabled: false })
      const saved = () => page.waitForResponse(r => r.url().endsWith('/codex-ws/state') && r.request().method() === 'POST' && r.ok())
      const selectSetting = async (label, value) => {
        const picker = control(label)
        if (await picker.inputValue() === value) return
        await Promise.all([saved(), picker.selectOption(value)])
        assert.equal(await picker.inputValue(), value)
      }
      if (modelSettingsOnly) {
        const fields = [
          ['Responses Lite', 'off', 'on'], ['加速模式', 'disabled', 'fast'], ['默认推理强度', 'default', 'low'],
          ['推理摘要', 'auto', 'concise'], ['输出详略', 'default', 'high'],
        ]
        const verify = async column => {
          await control('Responses Lite').waitFor()
          for (const field of fields) {
            const picker = modelPanel.getByRole('combobox', { name: field[0], exact: true })
            assert.equal(await picker.inputValue(), field[column], field[0])
          }
        }
        await selected('SSE')
        await selected('禁用')
        assert.equal(await section('加速模式').count() + await section('Responses Lite').count(), 0)
        await verify(1)
        assert.equal(await modelPanel.getByRole('combobox').count(), fields.length)
        assert.equal(await resetModel.isDisabled(), true)
        assert.deepEqual(await control('默认推理强度').locator('option').evaluateAll(options => options.map(o => o.value)),
          ['default', 'low', 'medium', 'high', 'xhigh', 'max'])
        assert.ok(await modelPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        await save(panel, 'channel-settings')
        await save(modelPanel, 'model-settings')
        const help = modelPanel.getByRole('note')
        const info = modelPanel.getByRole('button', { name: 'Responses Lite说明', exact: true })
        assert.equal(await modelPanel.getByRole('button', { name: /说明$/ }).count(), 1)
        assert.equal(await modelPanel.locator('button:has(svg)').count(), 1)
        assert.ok(await info.locator('svg circle').count())
        assert.equal(await info.getAttribute('aria-expanded'), 'false')
        await click(info)
        await help.waitFor()
        assert.equal(await info.getAttribute('aria-controls'), await help.getAttribute('id'))
        assert.equal(await info.getAttribute('aria-expanded'), 'true')
        assert.match(await help.innerText(), /GPT-5[.]5/)
        assert.match(await help.innerText(), /GPT-6/)
        assert.ok(await help.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        await save(modelPanel, 'model-help')
        if (process.argv[3]) {
          await page.emulateMedia({ colorScheme: 'dark' })
          await save(modelPanel, 'model-help-dark')
          await page.emulateMedia({ colorScheme: 'light' })
        }
        await click(info)
        await help.waitFor({ state: 'hidden' })
        await click(info)
        await help.waitFor()
        await info.press('Escape')
        await help.waitFor({ state: 'hidden' })
        if (mode === 'desktop') {
          const id = settings.getByRole('textbox', { name: '模型 ID 1', exact: true })
          await id.fill('unsaved-model')
          await control('加速模式').selectOption('fast')
          const alert = modelPanel.getByRole('alert')
          await alert.waitFor()
          assert.match(await alert.innerText(), /请先保存模型/)
          assert.equal(await settings.locator('.dsh-codex-model [role=alert]').count(), 0)
          assert.equal(await control('加速模式').inputValue(), 'disabled')
          await id.fill('custom-model')
          await alert.waitFor({ state: 'hidden' })
        }
        for (const [label, , value] of fields) await selectSetting(label, value)
        await verify(2)
        assert.equal(await resetChannel.isDisabled(), true, 'model changes never dirty the channel')
        await change('30 分钟')
        await Promise.all([saved(), click(resetChannel)])
        await selected('默认')
        await verify(2)
        await closeSettings()
        if (mode === 'desktop') {
          await status('SSE')
          await click(modelTrigger)
          const picker = page.locator('.cw-power:visible')
          await picker.getByText('轻度', { exact: true }).waitFor()
          assert.equal(await effort.getAttribute('aria-valuetext'), '轻度')
          await effort.press('End')
          await picker.getByText('Max', { exact: true }).waitFor()
          await click(picker.locator('.cw-reset'))
          await picker.getByText('轻度', { exact: true }).waitFor()
          await picker.getByRole('slider', { disabled: false }).waitFor()
          assert.equal(await picker.locator('.cw-reset').isDisabled(), true)
          await click(modelTrigger)
          await effort.waitFor({ state: 'hidden' })
          const message = 'Check model-specific options'
          await input.fill(message)
          await click(button('发送消息'))
          await page.locator('p').filter({ hasText: /^Local SSE reply$/ }).first().waitFor()
          const main = requests.find(r => r.body.input.some(item => item.role === 'user' && item.content?.some?.(p => p.text === message)))
          assert.ok(main, 'expected the conversation request, not its asynchronous title')
          assert.equal(main.body.model, 'custom-model')
          assert.deepEqual(main.body.reasoning, { effort: 'low', summary: 'concise', context: 'all_turns' })
          assert.equal(main.body.service_tier, 'priority')
          assert.equal(main.body.text.verbosity, 'high')
        }
        await openSettings()
        await expandModel(1)
        await verify(2)
        await permission(true)
        const videoInput = settings.getByRole('checkbox', { name: '视频', exact: true })
        await Promise.all([saved(), click(videoInput.locator('..'))])
        await settings.getByRole('checkbox', { name: '视频', checked: true, disabled: false }).waitFor()
        await click(modelOption(1))
        await expandModel(2)
        await verify(1)
        await selectSetting('加速模式', 'ultrafast')
        await click(modelOption(2))
        await expandModel(1)
        await verify(2)
        await change('12 小时')
        await Promise.all([saved(), click(resetModel)])
        await verify(1)
        assert.equal(await resetModel.isDisabled(), true)
        assert.equal(await permitted.getAttribute('aria-checked'), 'false')
        assert.equal(await videoInput.isChecked(), false)
        await selected('12 小时')
        await click(modelOption(1))
        await expandModel(2)
        assert.equal(await control('加速模式').inputValue(), 'ultrafast')
        await Promise.all([saved(), click(resetModel)])
        await verify(1)
        await Promise.all([saved(), click(resetChannel)])
        await selected('默认')
        await setMode(false)
        await modelPanel.waitFor({ state: 'detached' })
        await closeSettings()
        assert.deepEqual(errors, [])
        console.log(mode, 'independent channel/model settings, Lite guide, persistence and scoped resets passed')
        continue
      }
      if (mode === 'desktop') {
        await selected('SSE')
        assert.equal(await resetChannel.isDisabled(), true)
        await change('WS 优先')
        await change('启用')
        await permitted.waitFor()
        assert.equal(await permitted.getAttribute('aria-checked'), 'false')
        await permission(true)
        await expandModel(2)
        await settings.getByRole('switch', { name: 'Persistent 模式', checked: false }).waitFor()
        await click(modelOption(2))
      } else {
        await settings.getByRole('switch', { name: 'Persistent 模式', checked: true }).waitFor()
      }
      assert.equal(await settings.locator('.dsh-codex-model').first().textContent(), 'Persistent 模式')
      await save(permitted.first().locator('xpath=ancestor::*[@data-row-key][1]'), 'persistent-setting')
      assert.equal(await control('Responses Lite').inputValue(), mode === 'desktop' ? 'off' : 'on')
      await selectSetting('Responses Lite', 'off')
      await selectSetting('Responses Lite', 'on')
      await click(modelOption(1))
      assert.deepEqual(await panel.locator('.choices .label,.choices button').allTextContents(), [
        '传输方式', 'WS 优先', 'WebSocket', 'SSE', '实时追加指令', '禁用', '启用',
        '远程压缩', '启用', '禁用', '提示缓存时长', '默认', '30 分钟', '12 小时',
        ...(mode === 'desktop' ? ['轮末自动压缩', '禁用', '启用', '异步预压缩', '禁用', '启用'] : []),
      ])
      assert.equal(await panel.locator('.hint').count(), 0)
      assert.doesNotMatch(await panel.textContent(), /通过 WebSocket|轮末空转|自动在后台预先压缩/)
      await click(advanced)
      await panel.waitFor({ state: 'hidden' })
      await click(advanced)
      await panel.waitFor()
      await selected('WS 优先')
      const feature = async (label, enabled) => {
        const button = section(label).getByRole('button', { name: enabled ? '启用' : '禁用', exact: true })
        if (await button.getAttribute('aria-pressed') !== 'true') await click(button)
        await section(label).getByRole('button', { name: enabled ? '启用' : '禁用', pressed: true, disabled: false }).waitFor()
      }
      const percent = label => section(label).getByRole('textbox', { name: label })
      const storedPreferences = () => page.evaluate(async () => {
        const { providers } = await (await fetch('codex-ws/state')).json()
        return providers.find(row => row.provider === 'demo-relay')
      })
      const resetButton = label => section(label).getByRole('button', { name: '恢复默认' + label, exact: true })
      const setPercent = async (label, value) => {
        const field = percent(label)
        const response = page.waitForResponse(r => r.url().endsWith('/codex-ws/state') && r.request().method() === 'POST' && r.ok())
        await field.fill(value)
        await field.press('Enter')
        await response
        await section(label).locator('input:not(:disabled)').waitFor()
      }
      const resetPercent = async label => {
        const response = page.waitForResponse(r => r.url().endsWith('/codex-ws/state') && r.request().method() === 'POST' && r.ok())
        await click(resetButton(label))
        await response
        await section(label).locator('input:not(:disabled)').waitFor()
      }
      await feature('实时追加指令', true)
      if (mode === 'desktop') await selected('启用')
      else {
        assert.equal(await section('异步预压缩').count(), 0)
        assert.equal(await section('轮末自动压缩').count(), 0)
        await change('启用')
      }
      if (mode === 'desktop') {
        assert.equal(await section('轮末压缩阈值').count(), 0)
        await feature('轮末自动压缩', true)
        assert.equal(await percent('轮末压缩阈值').inputValue(), '65')
        assert.equal(await resetButton('轮末压缩阈值').isDisabled(), true)
        await percent('轮末压缩阈值').fill('120')
        await percent('轮末压缩阈值').press('Enter')
        await section('轮末压缩阈值').getByRole('alert').getByText('请输入 1–100 的整数。').waitFor()
        assert.equal(await percent('轮末压缩阈值').getAttribute('aria-invalid'), 'true')
        await change('30 分钟')
        assert.equal((await storedPreferences()).postTurnCompactPercent, 65)
        assert.equal(await percent('轮末压缩阈值').inputValue(), '120')
        await percent('轮末压缩阈值').press('Escape')
        await section('轮末压缩阈值').getByRole('alert').waitFor({ state: 'hidden' })
        assert.equal(await percent('轮末压缩阈值').getAttribute('aria-invalid'), null)
        assert.equal(await percent('轮末压缩阈值').inputValue(), '65')
        // A dirty threshold input must not swallow clicks on sibling controls.
        await percent('轮末压缩阈值').fill('77')
        await change('12 小时')
        const stored = await storedPreferences()
        assert.equal(stored.cacheTtl, '12h')
        assert.equal(stored.postTurnCompactPercent, 77)
        await closeSettings()
        await openSettings()
        assert.equal(await percent('轮末压缩阈值').inputValue(), '77')
        await change('默认')
        await setPercent('轮末压缩阈值', '80')
        assert.equal(await percent('轮末压缩阈值').inputValue(), '80')
        assert.equal(await resetButton('轮末压缩阈值').isDisabled(), false)
        await resetPercent('轮末压缩阈值')
        assert.equal(await percent('轮末压缩阈值').inputValue(), '65')
        assert.equal(await resetButton('轮末压缩阈值').isDisabled(), true)
        await setPercent('轮末压缩阈值', '72')
        assert.equal(await percent('轮末压缩阈值').inputValue(), '72')
        await feature('异步预压缩', true)
        assert.equal(await percent('预压缩阈值').inputValue(), '65')
        assert.equal(await resetButton('预压缩阈值').isDisabled(), true)
        await setPercent('预压缩阈值', '70')
        assert.equal(await percent('预压缩阈值').inputValue(), '70')
        await resetPercent('预压缩阈值')
        assert.equal(await percent('预压缩阈值').inputValue(), '65')
      } else {
        await section('轮末自动压缩').getByRole('button', { name: '启用', pressed: true }).waitFor()
        assert.equal(await percent('轮末压缩阈值').inputValue(), '72')
        assert.equal(await percent('预压缩阈值').inputValue(), '70')
        await resetPercent('轮末压缩阈值')
        assert.equal(await percent('轮末压缩阈值').inputValue(), '65')
        await setPercent('轮末压缩阈值', '72')
        await resetPercent('预压缩阈值')
        assert.equal(await percent('预压缩阈值').inputValue(), '65')
      }
      assert.equal(await resetChannel.isDisabled(), false)
      // The mobile viewport reopens the same provider edited by the desktop run.
      if (mode === 'mobile') { await selected('12 小时'); await change('默认') }
      else await selected('默认')
      await percent('预压缩阈值').fill('70')
      await change('30 分钟')
      const combined = await storedPreferences()
      assert.equal(combined.asyncCompactPercent, 70)
      assert.equal(combined.cacheTtl, '30m')
      await change('12 小时')
      await save(panel, 'mode-on')
      assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
      const editProvider = provider => click(settings.getByRole('button', { name: new RegExp('编辑 ' + provider) }))
      const cancel = () => click(settings.getByRole('button', { name: '取消', exact: true }))
      const protocol = settings.getByRole('combobox', { name: 'API 协议' })
      await protocol.selectOption('openai-completions')
      await panel.waitFor({ state: 'hidden' })
      await protocol.selectOption('openai-responses')
      await panel.waitFor()
      await cancel()
      await panel.waitFor({ state: 'hidden' })
      await editProvider('completions-relay')
      assert.equal(await panel.isVisible(), false, 'editing another protocol keeps controls hidden')
      await cancel()
      await editProvider('demo-relay')
      await expand()
      await change('SSE')
      await expandModel(1)
      await selectSetting('加速模式', 'fast')
      await closeSettings()
      await status('SSE')
      const originalCaption = await modelTrigger.getAttribute('aria-label')
      await choose(true)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await badge.getByLabel('Persistent').waitFor()
      await choose(false)
      assert.equal(await modelTrigger.getAttribute('aria-label'), originalCaption)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await status('SSE')
      await openSettings()
      await selected('SSE')
      await expandModel(1)
      assert.equal(await control('加速模式').inputValue(), 'fast')
      await click(modelOption(1))
      await selected('启用')
      await selected('12 小时')
      await section('轮末自动压缩').getByRole('button', { name: '启用', pressed: true }).waitFor()
      assert.equal(await percent('轮末压缩阈值').inputValue(), '72')
      assert.equal(await percent('预压缩阈值').inputValue(), '70')
      assert.equal(await section('实时追加指令').count(), 0)
      await section('异步预压缩').getByRole('button', { name: '启用', pressed: true }).waitFor()
      await setMode(false)
      await closeSettings()
      await badge.waitFor({ state: 'hidden' })
      await click(modelTrigger)
      await page.getByRole('menuitem', { name: /推理等级/ }).first().waitFor()
      assert.equal(await page.locator('.cw-power').count(), 0)
      await click(modelTrigger)
      await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/codex-ws/state') && r.request().method() === 'GET' && r.ok()),
        page.reload({ waitUntil: 'domcontentloaded' }),
      ])
      await card.getByRole('button', { name: /Custom Model/ }).waitFor()
      await openSettings()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      assert.equal(await badge.count(), 0)
      await setMode(true)
      await selected('SSE')
      await expandModel(1)
      assert.equal(await control('加速模式').inputValue(), 'fast')
      await selected('启用')
      await click(panel.getByRole('group', { name: '远程压缩' }).getByRole('button', { name: '禁用' }))
      await selected('禁用')
      assert.equal(await section('异步预压缩').count(), 0)
      assert.equal(await section('轮末自动压缩').count(), 0)
      assert.equal(await section('轮末压缩阈值').count(), 0)
      assert.equal(await section('预压缩阈值').count(), 0)
      await change('WS 优先')
      await section('实时追加指令').getByRole('button', { name: '启用', pressed: true }).waitFor()
      await selectSetting('加速模式', 'ultrafast')
      await panel.getByRole('switch', { checked: true, disabled: false }).waitFor()
      await save(modelPanel, 'fast')
      await closeSettings()
      await status('WS')
      await save(card, 'ws')
      if (mode === 'desktop') {
        const send = async (transport, message) => {
          const before = requests.length
          const replies = page.getByText('Local ' + transport + ' reply', { exact: true })
          const count = await replies.count()
          await input.fill(message)
          await click(button('发送消息'))
          await replies.nth(count).waitFor()
          await status(transport)
          const main = requests.slice(before).find(req => req.method === transport && req.body.input.some(item =>
            item.role === 'user' && item.content?.some?.(part => part.text === message)))
          assert.ok(main, 'expected the conversation request, not its asynchronous title')
          assert.equal(main.body.service_tier, 'ultrafast')
          assert.equal(main.body.prompt_cache_options?.ttl, '12h')
          return main.body
        }
        const first = await send('SSE', 'First local test')
        assert.equal(first.reasoning?.experimental, undefined)
        assert.ok(handshakes > 0)
        allowWS = true
        await choose(true)
        const second = await send('SSE', 'Second local test') // Fallback persists even when WS is available again.
        assert.deepEqual(second.reasoning, { experimental: { persistent: { deadline: '24h' } } })
        assert.ok(hasTool(second, 'clock'))
        await choose(false)
        await openSettings()
        await change('WebSocket')
        await change('WS 优先')
        await closeSettings()
        await send('WS', 'New transport selection')
      }
      await openSettings()
      await expandModel(1)
      await permission(false)
      await closeSettings()
      await click(modelTrigger)
      await effort.waitFor()
      assert.equal(await menuToggle.count(), 0)
      await click(modelTrigger)
      await openSettings()
      await expandModel(1)
      await permission(true)
      await selectSetting('加速模式', 'disabled')
      await click(modelOption(1))
      await change('WS 优先')
      if (mode === 'mobile') {
        await Promise.all([saved(), click(resetChannel)])
        await selected('SSE')
        assert.equal((await storedPreferences()).modelSettings['custom-model'].responsesLite, true)
        await selected('禁用')
        assert.equal(await section('轮末自动压缩').count(), 0)
        assert.equal(await section('异步预压缩').count(), 0)
        await selected('默认')
        assert.equal(await resetChannel.isDisabled(), true)
      }
      await setMode(false)
      await closeSettings()
      await badge.waitFor({ state: 'hidden' })
      assert.deepEqual(errors, [])
      console.log(mode, 'native fold, model opt-in, Persistent menu, protocol filter, reload, status and restore passed')
    } catch (error) {
      console.log('UI errors', errors, 'handshakes', handshakes, 'requests', requests.map(r => r.method))
      if (powerOnly) console.log(await page.locator('.cw-power, .dsh-claude-effort-btn, .dsh-claude-effort-popover').evaluateAll(nodes =>
        nodes.map(n => [n.className, n.dataset.surface, n.offsetWidth, n.offsetHeight, n.querySelector('.cw-title')?.textContent, n.querySelectorAll('.cw-point').length])))
      console.log((await page.locator('body').ariaSnapshot()).slice(-1300))
      throw error
    } finally { await page.close() }
  }
} finally {
  await browser?.close()
  server.kill('SIGTERM')
  await exited
  for (const socket of sockets.clients) socket.terminate()
  sockets.close()
  relay.close()
}
