import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import type { ActiveTransport, Transport } from '../shared/contracts.ts'
import { ResponseStreamMapper, buildCreateBody, projectOptions, abortedFinish, errorFinish, type Projection } from './responses.ts'
import { runTransport, TransportError } from './transport.ts'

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
  onTransport?: (transport: ActiveTransport) => void,
): AsyncGenerator<StreamChunk> {
  let secret: string | undefined
  let transport: Transport | undefined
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
    const mapper = new ResponseStreamMapper({ provider, model, baseURL: settings.baseURL, source: settings.source }, secret)
    const projected = await whileActive(projectOptions(options, projection), signal)
    signal?.throwIfAborted()
    const { body, requestId } = buildCreateBody(settings, projected, { transport, profile: projection.profile })
    let finish: StreamChunk | undefined
    for await (const event of runTransport(settings, transport, { body, requestId, sessionId, provider, purpose, signal, onTransport })) {
      signal?.throwIfAborted()
      for (const chunk of mapper.handleEvent(event)) {
        signal?.throwIfAborted()
        if (chunk.type === 'finish') finish = chunk
        else yield chunk
      }
      // Close a rejected lease before it can commit a misleading "completed" snapshot.
      if (finish?.type === 'finish' && finish.reason.kind !== 'stop' && finish.reason.kind !== 'tool-calls') break
    }
    // Release the socket first. DSH consumers are free to stop as soon as they receive finish.
    signal?.throwIfAborted()
    yield finish ?? errorFinish(new TransportError('Stream ended without a terminal response event', { code: 'STREAM_CLOSED' }))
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
      yield errorFinish(new TransportError(
        error.message + ' — WebSocket 连接失败，可在「设置 → 模型」中将该渠道切换为 SSE 或 WebSocket 优先',
        { code: error.code },
      ), { secret })
      return
    }
    yield errorFinish(error, { secret })
  }
}
