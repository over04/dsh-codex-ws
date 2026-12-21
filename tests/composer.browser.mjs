// Run only through compat exec so the plugin and the fake provider stay in a disposable DSH profile.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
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
const env = { ...process.env, DEMO_PROVIDER_KEY: 'offline-test-only' }
execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', spec, '--store-dir', store, '--ignore-scripts'], { env, cwd: dir })
const patch = join(dir, 'demo.patch.yml')
await writeFile(patch, `- id: agent-default-model
  config:
    provider: demo-relay
    model: custom-model
- id: llm-pi-ai
  config:
    providers:
      demo-relay:
        api: openai-responses
        models:
          - id: custom-model
            name: Custom Model
            contextWindow: 8192
            maxTokens: 1024
        apiKeyEnv: DEMO_PROVIDER_KEY
        baseURL: http://127.0.0.1:1/v1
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
  for (const mode of ['desktop', 'mobile']) {
    const page = await browser.newPage({
      ...(mode === 'mobile' ? devices['iPhone 13'] : { viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 }),
      locale: 'zh-CN', colorScheme: 'light',
    })
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    const welcome = page.getByRole('button', { name: /^(继续|Continue|下一步)$/ })
    const input = page.locator('[data-composer-input]:visible').first()
    const card = page.locator('[data-composer-card]:visible').first()
    const buttons = card.locator('.dsh-codex-ws-btn')
    const transport = buttons.first()
    const fast = buttons.nth(1)
    try {
      if (await welcome.waitFor({ timeout: 4500 }).then(() => true, () => false)) {
        await welcome.click()
        await welcome.waitFor({ state: 'hidden' })
      }
      await input.waitFor()
      await transport.waitFor()
      assert.equal(await buttons.count(), 2)
      assert.equal(await transport.innerText(), 'WS')
      const save = async name => {
        if (process.argv[2]) await card.screenshot({ path: join(process.argv[2], mode + '-' + name + '.png'), animations: 'disabled' })
      }
      await transport.click({ trial: true })
      await save('ws')
      const click = async (button, pressed) => {
        if (mode === 'mobile') await button.tap()
        else await button.click()
        await button.and(page.locator('[data-pending="false"][aria-pressed="' + pressed + '"]')).waitFor()
      }
      await click(transport, false)
      assert.equal(await transport.innerText(), 'SSE')
      await click(fast, true)
      await save('fast')
      await page.evaluate(() => localStorage.removeItem('dsh-codex-ws:v4'))
      await page.reload({ waitUntil: 'domcontentloaded' })
      await fast.waitFor()
      assert.equal(await transport.innerText(), 'SSE')
      assert.equal(await fast.getAttribute('aria-pressed'), 'true')
      await click(fast, false)
      await click(transport, true)
      assert.deepEqual(errors, [])
      console.log(mode, 'WS → SSE, Fast, reload and restore passed')
    } finally { await page.close() }
  }
} finally {
  await browser?.close()
  server.kill('SIGTERM')
  await exited
}
