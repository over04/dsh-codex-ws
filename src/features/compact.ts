import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { checkpointBlock, isCompaction, retainedUsers } from './checkpoint.ts'
import { answerBinding } from './continuation.ts'
import { providerFailure, safeMessage, usageOf } from './failure.ts'
import { replayBlocks, timingItem } from './replay.ts'
import { buildCreateBody, projectOptions, type Projection } from './responses.ts'
import { requestHeaders, runTransport, TransportError, type RequestPath } from './transport.ts'
import { eventError, eventUsage, hasResponseWork, nonempty, terminalType, type CreateBody } from './wire.ts'

// DSH's compaction package supplies this augmentation in the host, not in this bundle.
declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { compaction: true }
}

interface WindowResult { output: Fields[]; usage?: unknown; requestPath: RequestPath | 'compact' }

// Retry only a definite protocol rejection. Quota, auth, timeouts, malformed or partial
// streams must never cause a second model request or a local summary.
function unsupportedTrigger(code: unknown, message: string, status?: number) {
  if (status && ![400, 422].includes(status)) return false
  const reason = `${String(code)} ${message}`
  return /compaction_trigger/i.test(reason) && /unsupported|not supported|invalid|unknown|unrecognized|not allowed|unexpected/i.test(reason)
}

// This proof is local to the transport. Never send a saved response ID on
// another socket or put the retained answer in the standalone summary range.
function continuationTail(settings: Settings, { provider, model }: GenerateOptions, prefix: CreateBody, answer?: Message) {
  if (answer?.role !== 'assistant' || !answer.content.every(b => b.type === 'text' || b.type === 'reasoning')) return
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source }
  const blocks = replayBlocks(answer.source, route, answer.content)
  if (!blocks.length) return
  const response = record(record(answer.source.replayState).response)
  const responseId = nonempty(response.responseId)
  if (!responseId || response.stopReason !== 'stop') return
  const { body } = buildCreateBody(settings, { provider, model, messages: [answer] }, { transport: settings.transport })
  if (!body.input.some(item => item.role === 'assistant')) return
  const bound = typeof response.codexWsBinding === 'string' &&
    response.codexWsBinding === answerBinding(settings, provider, prefix, responseId, answer.content, blocks)
  return { responseId, items: body.input, bound }
}

async function v2(settings: Settings, options: GenerateOptions, body: CreateBody, requestId: string, answer?: Message, turnKey?: string): Promise<WindowResult | undefined> {
  const { provider, sessionId, signal } = options
  const cacheKey = body.prompt_cache_key
  const tail = cacheKey ? continuationTail(settings, options, body, answer) : undefined
  const input = tail?.bound ? [...body.input, ...tail.items] : body.input
  const done: Fields[] = []
  let completed: Fields | undefined
  let usage: unknown
  let requestPath: RequestPath | undefined
  let workStarted = false
  try {
    for await (const event of runTransport(settings, settings.transport, {
      provider, sessionId, signal, requestId,
      // A live turn owns its routing state independently of prompt cache opt-in.
      purpose: cacheKey || turnKey ? undefined : 'codex-compact-v2',
      compactionTail: tail,
      turnKey,
      bounded: !turnKey,
      onTransport: (_, path) => { requestPath = path },
      body: { ...body, input: [...input, { type: 'compaction_trigger' }] },
    })) {
      workStarted ||= hasResponseWork(event)
      usage = eventUsage(event) ?? usage
      if (event.type === 'response.output_item.done' && isRecord(event.item)) done.push(event.item)
      const terminal = terminalType(event)
      if (!terminal) continue
      if (terminal !== 'completed') {
        const failure = providerFailure(event, settings.apiKey)
        if (terminal === 'failed' && !workStarted && unsupportedTrigger(eventError(event).code, failure.message, failure.status)) return
        throw Error('Codex 远程压缩失败：' + failure.message)
      }
      completed = record(event.response)
    }
  } catch (error) {
    if (error instanceof TransportError) {
      if (!workStarted && !error.workStarted && error.status && unsupportedTrigger(error.code, error.message, error.status)) return
      throw Error('Codex 远程压缩失败：' + safeMessage(error.message, settings.apiKey))
    }
    throw error
  }
  if (!completed || !requestPath) throw Error('Codex 远程压缩流提前结束')
  const output = Array.isArray(completed.output) && completed.output.length ? completed.output : done
  const items = output.filter(item => record(item).type === 'compaction')
  if (items.length !== 1 || !isCompaction(items[0])) {
    throw Error('Codex 远程压缩未返回唯一有效的加密检查点')
  }
  const checkpoint: Fields[] = [items[0]]
  if (settings.persistent) {
    const deadline = output.map(record).find(item => item.type === 'reasoning_deadline')
    const timing = deadline && timingItem(deadline)
    if (timing) checkpoint.push(timing)
  }
  return { output: checkpoint, usage, requestPath }
}

// DSH replays its protected system head outside the replacement. Some compact
// endpoints echo it (possibly with a new id); keep all other items in order.
function echoesHead(item: Fields | undefined, head: string | undefined) {
  if (!head || item?.type !== 'message' || (item.role !== 'developer' && item.role !== 'system')) return false
  const parts = item.content
  return parts === head || (Array.isArray(parts) && parts.length === 1 &&
    record(parts[0]).type === 'input_text' && record(parts[0]).text === head)
}

async function standalone(settings: Settings, body: CreateBody, head: string | undefined, signal: AbortSignal, requestId: string, sessionId?: string): Promise<WindowResult> {
  // Use only compact-supported fields. Moving the developer prefix to top-level
  // instructions or dropping the tool definitions changes the cacheable prompt.
  const { model, input, tools, reasoning, service_tier, prompt_cache_key } = body
  const response = await fetch(`${settings.sseUrl}/compact`, {
    method: 'POST', redirect: 'error', signal,
    headers: { ...requestHeaders(settings, { body, requestId, sessionId }), 'content-type': 'application/json' },
    body: JSON.stringify({ model, input, tools, reasoning, service_tier, prompt_cache_key }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error(`Codex /responses/compact: HTTP ${response.status}`)
  }
  const result = record(await response.json().catch(() => null))
  if (result.error || (result.status && result.status !== 'completed') || !Array.isArray(result.output) || !result.output.every(isRecord)) {
    throw Error('Codex /responses/compact 返回了无效的压缩窗口')
  }
  const output = echoesHead(result.output[0], head) ? result.output.slice(1) : result.output
  return { output, usage: result.usage, requestPath: 'compact' }
}

export async function remoteSummary(settings: Settings, options: GenerateOptions, projection: Projection, answer?: Message, turnKey?: string) {
  if (settings.configurationError) throw Error(settings.configurationError)
  const { provider, model } = options
  // Both remote paths belong to the conversation. Only clear the auxiliary
  // purpose on this copy: native DSH summaries still have a separate cache key.
  const projected = await projectOptions({ ...options, purpose: undefined }, projection, settings)
  const userItems: Fields[] = []
  const { body, requestId } = buildCreateBody(settings, projected, { transport: settings.transport, profile: projection.profile, userItems })
  const signal = options.signal ?? new AbortController().signal
  signal.throwIfAborted()
  let result = await v2(settings, options, body, requestId, answer, turnKey)
  if (result) {
    result.output = [...retainedUsers(body.input, userItems), ...result.output]
  } else {
    signal.throwIfAborted()
    const head = projected.messages[0]
    const instructions = head?.role === 'system'
      ? head.content.map(part => part.type === 'text' ? part.text : '').join('') || undefined
      : undefined
    result = await standalone(settings, body, instructions, AbortSignal.any([signal, AbortSignal.timeout(settings.streamIdleTimeoutMs)]),
      requestId, options.sessionId)
  }
  signal.throwIfAborted()
  // Compaction changes the window, not the turn. Keep the existing cutoff when
  // a relay returns only the encrypted checkpoint, never issue a renewal here.
  if (settings.persistent && !result.output.some(item => item.type === 'reasoning_deadline')) {
    const latest = [...body.input].reverse().find(item => item.type === 'reasoning_deadline')
    const cutoff = latest && timingItem(latest)
    if (cutoff) result.output.push(cutoff)
  }
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source }
  const usage = usageOf(result.usage)
  const summary = [checkpointBlock(route, result.output, result.requestPath)]
  return { provider, model, summary, ...(usage ? { usage } : {}) }
}
