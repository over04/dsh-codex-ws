import type { ContentBlock, GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import { record, type ActiveTransport, type Fields, type Transport } from '../shared/contracts.ts'
import { answerBinding } from './continuation.ts'
import { guardReplay, usageOf } from './failure.ts'
import { eventUsage, hasResponseWork, nonempty, terminalType } from './wire.ts'
import { ResponseStreamMapper, buildCreateBody, projectOptions, abortedFinish, errorFinish, type Projection } from './responses.ts'
import { runTransport, TransportError, type RequestPath } from './transport.ts'
import { turnKey } from './routing.ts'

// Some host services (notably credential resolution) have no signal parameter.
export async function whileActive<T>(pending: Promise<T>, signal?: AbortSignal) {
  if (!signal) return pending
  let abort: (() => void) | undefined
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([pending, cancelled]) }
  finally { if (abort) signal.removeEventListener('abort', abort) }
}

export async function* interceptedStream(
  options: GenerateOptions,
  resolveRuntime: () => Promise<{ settings: Settings; transport: Transport }>,
  projection: Projection,
  onTransport?: (transport: ActiveTransport, path: RequestPath) => void,
): AsyncGenerator<StreamChunk> {
  let secret: string | undefined
  let transport: Transport | undefined
  let workStarted = false
  let pendingUsage: TokenUsage | undefined
  try {
    const { signal, sessionId, provider, purpose, model } = options
    signal?.throwIfAborted()
    const runtime = await whileActive(resolveRuntime(), signal)
    signal?.throwIfAborted()
    const { settings } = runtime
    transport = runtime.transport
    if (settings.configurationError) {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        message: settings.configurationError, code: 'INVALID_CONFIGURATION',
      } } }
      return
    }
    secret = settings.apiKey
    const mapper = new ResponseStreamMapper({ provider, model, baseURL: settings.baseURL, source: settings.source,
      persistent: settings.persistent && !purpose }, secret)
    const projected = await whileActive(projectOptions(options, projection), signal)
    signal?.throwIfAborted()
    const { body, requestId } = buildCreateBody(settings, projected, { transport, profile: projection.profile })
    const content: ContentBlock[] = []
    let finish: StreamChunk | undefined
    let requestPath: RequestPath | undefined
    for await (const event of runTransport(settings, transport, {
      body, requestId, sessionId, provider, purpose, signal,
      turnKey: transport === 'auto' && sessionId && !purpose ? turnKey(options.messages) : undefined,
      onTransport(mode, path) { requestPath = path; onTransport?.(mode, path) },
    })) {
      signal?.throwIfAborted()
      workStarted ||= hasResponseWork(event)
      // Some relays report cumulative usage before the terminal snapshot. Emit it at most once.
      if (!terminalType(event)) pendingUsage = usageOf(eventUsage(event)) ?? pendingUsage
      for (const chunk of mapper.handleEvent(event)) {
        signal?.throwIfAborted()
        if (chunk.type === 'finish') finish = chunk
        else {
          if (chunk.type === 'block-end') content[chunk.index] = chunk.block
          if (chunk.type === 'usage') pendingUsage = undefined
          yield chunk
        }
      }
      // Close a rejected lease before it can commit a misleading "completed" snapshot.
      if (finish?.type === 'finish' && finish.reason.kind !== 'stop' && finish.reason.kind !== 'tool-calls') break
    }
    // Release the socket first. DSH consumers are free to stop as soon as they receive finish.
    signal?.throwIfAborted()
    if (!purpose && sessionId && finish?.type === 'finish' && finish.replayState) {
      const replay = finish.replayState
      const response: Fields = { ...record(replay.response), codexWsPath: requestPath }
      const id = nonempty(response.responseId)
      if (body.prompt_cache_key && finish.reason.kind === 'stop' && id && content.length && replay.blocks?.length === content.length) {
        response.codexWsBinding = answerBinding(settings, provider, body, id, content, replay.blocks)
      }
      finish = { ...finish, replayState: { ...replay, response } }
    }
    if (pendingUsage) yield { type: 'usage', usage: pendingUsage }
    finish ??= errorFinish(new TransportError('Stream ended without a terminal response event', { code: 'STREAM_CLOSED' }))
    yield guardReplay(finish, workStarted)
  } catch (error) {
    if (options.signal?.aborted) {
      yield abortedFinish()
      return
    }
    if (error instanceof Error && 'code' in error && error.code === 'IMAGE_OFFLOAD_REQUIRED' &&
        'offloadImages' in error && typeof error.offloadImages === 'number') {
      const { code, message, offloadImages } = error
      yield { type: 'finish', reason: { kind: 'error', failure: { code, message, offloadImages } } }
      return
    }
    if (error instanceof TransportError && error.phase === 'connect' && transport === 'websocket') {
      error.message += ' — WebSocket 连接失败，当前渠道设为仅 WebSocket'
    }
    if (error instanceof TransportError) {
      workStarted ||= error.workStarted
      pendingUsage = usageOf(error.usage) ?? pendingUsage
    }
    if (pendingUsage) yield { type: 'usage', usage: pendingUsage }
    yield guardReplay(errorFinish(error, { secret }), workStarted)
  }
}
