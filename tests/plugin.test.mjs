import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Config, apply, inject, name } from 'dsh-codex-ws'

test('installed exports retain the Cordis identity, Web entry, locales and icon', () => {
  assert.equal(name, 'codex-ws')
  assert.equal(typeof apply, 'function')
  assert.equal(Config.dict.transport, undefined, 'transport is edited only on Responses provider cards')
  assert.ok(inject.includes('llm'))
  const readExport = key => readFileSync(fileURLToPath(import.meta.resolve('dsh-codex-ws/' + key)), 'utf8')
  assert.match(readExport('client'), /__ModuleLoader__/)
  assert.match(readExport('icon'), /<svg\b/)
  for (const lang of ['en', 'zh']) {
    assert.equal(JSON.parse(readExport('locale/' + lang + '.json')).meta.title, 'Codex WS')
  }
})
