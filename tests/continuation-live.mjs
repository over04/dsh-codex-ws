/** Opt-in relay test using only synthetic messages. Run with Node.js 24+.
 * Does not print credentials, request bodies or response identifiers.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { resolveSettings } from '../src/host/config.ts'
import { remoteSummary } from '../src/features/compact.ts'
import { interceptedStream } from '../src/features/stream.ts'
import { mountSocketPool, closeIdleSockets } from '../src/features/transport.ts'

const NativeWebSocket = globalThis.WebSocket
const sent = []
globalThis.WebSocket = class extends NativeWebSocket {
  send(data) {
    const body = JSON.parse(data)
    sent.push({ bytes: Buffer.byteLength(data), incremental: typeof body.previous_response_id === 'string', inputItems: body.input?.length })
    return super.send(data)
  }
}
const flags = process.argv.slice(2).filter(arg => arg.startsWith('--'))
assert.ok(flags.every(arg => ['--compact', '--reinstall', '--reconnect'].includes(arg)), 'unknown option')
const reinstall = flags.includes('--reinstall')
const reconnect = flags.includes('--reconnect')
assert.ok(!reinstall || !reconnect, 'choose either --reinstall or --reconnect')
const compact = reinstall || reconnect || flags.includes('--compact')
const root = {}
let sockets = mountSocketPool(root)
const settings = { ...resolveSettings({ baseURL: process.env.CODEX_WS_TEST_BASE_URL, apiKeyEnv: 'CODEX_WS_TEST_API_KEY' }),
  transport: 'websocket', fast: 'disabled', socketPool: sockets.pool }
if (settings.configurationError) throw new Error(settings.configurationError)
const sessionId = `incremental-test-${randomUUID()}`
const marker = `orchid-${randomUUID().slice(0, 8)}`
const messages = [{ role: 'user', content: [{ type: 'text', text: `Remember the marker ${marker}. Reply with only ACK. Background padding: ${'Synthetic context for transport verification. '.repeat(300)}` }] }]
// Leave a cacheable developer prefix even when the checkpoint replaces all user history.
if (compact) messages.unshift({ role: 'system', content: [{ type: 'text', text: 'Synthetic stable prefix for cache measurement. '.repeat(300) }] })
const signal = AbortSignal.timeout(compact ? 240000 : 90000)
const model = process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'gpt-6-astra'
const options = { provider: 'openai', model, messages, reasoningEffort: 'low', maxTokens: 2048, sessionId, signal }
const samples = []
function sample(stage, path, usage) {
  const read = usage?.cacheReadTokens ?? null
  const input = usage ? usage.inputTokens + (read ?? 0) + (usage.cacheWriteTokens ?? 0) : null
  samples.push({ stage, path, input, read })
}
async function call(stage) {
  const assembler = new BlockAssembler()
  let path
  const onTransport = (_, mode) => { path = mode }
  const stream = interceptedStream(options, async () => ({ settings, transport: 'websocket' }), {}, onTransport)
  for await (const chunk of stream) {
    assembler.push(chunk)
    if (chunk.type === 'finish') assert.equal(chunk.reason.kind, 'stop', 'successful response required')
  }
  sample(stage, path, assembler.usage)
  return assembler.message({ provider: options.provider, model, replayState: assembler.replayState })
}
try {
  messages.push(await call('initial'))
  messages.push({ role: 'user', content: [{ type: 'text', text: 'What marker did I ask you to remember? Reply with the marker only.' }] })
  const answer = await call('warm')
  const recalled = answer.content.filter(block => block.type === 'text').map(block => block.text).join('')
  assert.ok(recalled.includes(marker), 'second response must recall first input marker')
  assert.equal(sent.length, 2, 'no fallback should be necessary on a supporting relay')
  assert.equal(sent[1].incremental, true)
  assert.equal(sent[1].inputItems, 1)
  if (compact) {
    if (reinstall || reconnect) {
      if (reconnect) closeIdleSockets(undefined, sockets.pool)
      sockets.dispose()
      sockets = mountSocketPool(root)
      settings.socketPool = sockets.pool
    }
    // DSH manual compaction leaves the last assistant answer outside its replacement.
    const result = await remoteSummary(settings, { ...options, purpose: 'compaction' }, {}, JSON.parse(JSON.stringify(answer)))
    sample('compact', result.summary[0].codexWs.requestPath, result.usage)
    const saved = { role: 'user', source: { kind: 'compact-checkpoint' }, content: result.summary }
    const ack = { role: 'user', content: [{ type: 'text', text: 'Reply only ACK.' }] }
    messages.splice(1, messages.length - 1, saved, answer, ack)
    messages.push(await call('new-window'), ack)
    await call('continued')
  }
  console.log(JSON.stringify({ requests: sent, remembered: true, uploadReduction: 1 - sent[1].bytes / sent[0].bytes, samples }, null, 2))
  if (compact) {
    assert.equal(samples[2].path, reconnect ? 'ws-restored' : 'ws-delta', 'unexpected V2 path')
    assert.equal(sent[2].incremental, !reconnect)
    if (reconnect) assert.ok(sent[2].inputItems > sent[0].inputItems)
    else assert.equal(sent[2].inputItems, 1)
    assert.equal(sent[3].incremental, false, 'checkpoint must start its own window')
    assert.equal(samples[4].path, 'ws-delta')
    for (const { stage, read } of samples.slice(1)) {
      assert.notEqual(read, null, `${stage}: provider omitted the cache counter`)
      assert.ok(read > 0, `${stage}: provider reported a cache miss`)
    }
  }
} finally {
  closeIdleSockets(undefined, sockets.pool)
  sockets.dispose()
  globalThis.WebSocket = NativeWebSocket
}
