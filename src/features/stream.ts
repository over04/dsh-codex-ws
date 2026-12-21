import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import type { Transport } from '../shared/contracts.ts'
import { ResponseStreamMapper, buildCreateBody, projectOptions, abortedFinish, errorFinish, type Projection } from './responses.ts'
import { runTransport, TransportError } from './transport.ts'

export async function* interceptedStream(
  options: GenerateOptions,
  resolveRuntime: () => Promise<{ settings: Settings; transport: Transport }>,
  projection: Projection,
): AsyncGenerator<StreamChunk> {
  const { settings, transport } = await resolveRuntime()
  if (settings.configurationError) {
    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          message: settings.configurationError,
          code: 'INVALID_CONFIGURATION',
        },
      },
    }
    return
  }
  const mapper = new ResponseStreamMapper()
  try {
    options.signal?.throwIfAborted()
    const projected = await projectOptions(options, projection)
    options.signal?.throwIfAborted()
    const { body, requestId } = buildCreateBody(settings, projected, { transport })
    for await (const event of runTransport(settings, transport, { body, requestId, sessionId: options.sessionId, signal: options.signal })) {
      for (const chunk of mapper.handleEvent(event)) yield chunk
    }
    if (!mapper.completed) {
      yield errorFinish(new TransportError('stream ended without a terminal response event', { phase: 'stream' }), {
        aborted: options.signal?.aborted === true,
      })
    }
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
      yield errorFinish(
        new TransportError(
          `${error.message} — WebSocket 连接失败；可点输入框旁的按钮切到 SSE，或在插件配置里把 transport 设为 auto`,
          { code: error.code },
        ),
      )
      return
    }
    yield errorFinish(error)
  }
}
