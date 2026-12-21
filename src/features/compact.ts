import { randomUUID } from 'node:crypto'
import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { checkpointBlock, isCompaction, retainedUsers } from './checkpoint.ts'
import { providerFailure, safeMessage, usageOf } from './failure.ts'
import { replayBlocks } from './replay.ts'
import { buildCreateBody, projectOptions, promptCacheKey, type Projection } from './responses.ts'
import { requestHeaders, runTransport, TransportError } from './transport.ts'
import { eventError, nonempty, terminalType, type CreateBody } from './wire.ts'

// DSH's compaction package supplies this augmentation in the host, not in this bundle.
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { compaction: true }
}

interface WindowResult { output: Fields[]; usage?: unknown }

// Retry only a definite protocol rejection. Quota, auth, timeouts, malformed or partial
// streams must never cause a second model request or a local summary.
function unsupportedTrigger(code: unknown, message: string, status?: number) {
  if (status && ![400, 422].includes(status)) return false
  const reason = `${String(code)} ${message}`
  return /compaction_trigger/i.test(reason) && /unsupported|not supported|invalid|unknown|unrecognized|not allowed|unexpected/i.test(reason)
}

// This proof is local to the transport. Never send a saved response ID on
// another socket or put the retained answer in the standalone summary range.
function continuationTail(settings: Settings, { provider, model }: GenerateOptions, answer?: Message) {
  if (answer?.role !== 'assistant' || settings.transport === 'sse') return
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source }
  if (!replayBlocks(answer.source, route, answer.content).length) return
  const response = record(record(answer.source.replayState).response)
  const responseId = nonempty(response.responseId)
  if (!responseId || response.stopReason !== 'stop') return
  const { body } = buildCreateBody(settings, { provider, model, messages: [answer] }, { transport: settings.transport })
  if (body.input.some(item => item.role === 'assistant')) return { responseId, items: body.input }
}

async function v2(settings: Settings, options: GenerateOptions, body: CreateBody, requestId: string, answer?: Message): Promise<WindowResult | undefined> {
  const { provider, sessionId, signal } = options
  // Only this V2 request borrows the chat identity. Native summaries also use
  // purpose=compaction; keep their key and the standalone fallback untouched.
  const cacheKey = body.prompt_cache_key ? promptCacheKey(sessionId) : undefined
  const done: Fields[] = []
  let completed: Fields | undefined
  let outputStarted = false
  try {
    for await (const event of runTransport(settings, settings.transport, {
      provider, sessionId, signal, requestId,
      purpose: cacheKey ? undefined : 'codex-compact-v2',
      compactionTail: cacheKey ? continuationTail(settings, options, answer) : undefined,
      body: { ...body, prompt_cache_key: cacheKey, input: [...body.input, { type: 'compaction_trigger' }] },
    })) {
      if (event.type.startsWith('response.output')) outputStarted = true
      if (event.type === 'response.output_item.done' && isRecord(event.item)) done.push(event.item)
      const terminal = terminalType(event)
      if (!terminal) continue
      if (terminal !== 'completed') {
        const failure = providerFailure(event, settings.apiKey)
        if (!outputStarted && unsupportedTrigger(eventError(event).code, failure.message, failure.status)) return
        throw Error('Codex 远程压缩失败：' + failure.message)
      }
      completed = record(event.response)
    }
  } catch (error) {
    if (error instanceof TransportError) {
      if (!outputStarted && unsupportedTrigger(error.code, error.message, error.status)) return
      throw Error('Codex 远程压缩失败：' + safeMessage(error.message, settings.apiKey))
    }
    throw error
  }
  if (!completed) throw Error('Codex 远程压缩流提前结束')
  const output = Array.isArray(completed.output) && completed.output.length ? completed.output : done
  const items = output.filter(item => record(item).type === 'compaction')
  if (items.length !== 1 || !isCompaction(items[0])) {
    throw Error('Codex 远程压缩未返回唯一有效的加密检查点')
  }
  return { output: [...retainedUsers(body.input), items[0]], usage: completed.usage }
}

/** Standalone Responses compact returns an entire ordered window. The protected DSH
 * system head stays outside that window, so send it as instructions instead of input. */
async function standalone(settings: Settings, body: CreateBody, instructions: string | undefined, signal: AbortSignal) {
  const input = instructions ? body.input.slice(1) : body.input
  const response = await fetch(`${settings.sseUrl}/compact`, {
    method: 'POST', redirect: 'error', signal,
    headers: { ...requestHeaders(settings, { body, requestId: randomUUID() }), 'content-type': 'application/json' },
    body: JSON.stringify({ model: body.model, input, instructions }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error(`Codex /responses/compact: HTTP ${response.status}`)
  }
  const result = record(await response.json().catch(() => null))
  if (result.error || (result.status && result.status !== 'completed') || !Array.isArray(result.output) || !result.output.every(isRecord)) {
    throw Error('Codex /responses/compact 返回了无效的压缩窗口')
  }
  return { output: result.output, usage: result.usage }
}

export async function remoteSummary(settings: Settings, options: GenerateOptions, projection: Projection, answer?: Message) {
  if (settings.configurationError) throw Error(settings.configurationError)
  const { provider, model } = options
  const projected = await projectOptions(options, projection)
  const { body, requestId } = buildCreateBody(settings, projected, { transport: settings.transport, profile: projection.profile })
  const signal = options.signal ?? new AbortController().signal
  signal.throwIfAborted()
  let result = await v2(settings, options, body, requestId, answer)
  if (!result) {
    signal.throwIfAborted()
    const head = projected.messages[0]
    const instructions = head?.role === 'system'
      ? head.content.map(part => part.type === 'text' ? part.text : '').join('') || undefined
      : undefined
    result = await standalone(settings, body, instructions, AbortSignal.any([signal, AbortSignal.timeout(settings.streamIdleTimeoutMs)]))
  }
  signal.throwIfAborted()
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source }
  const usage = usageOf(result.usage)
  return { provider, model, summary: [checkpointBlock(route, result.output)], ...(usage ? { usage } : {}) }
}
