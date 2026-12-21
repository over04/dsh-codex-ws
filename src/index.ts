import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { HostContext } from './host/context.ts'
import { createRuntime } from './host/runtime.ts'
import { registerStateRoute } from './host/state.ts'
import { interceptedStream } from './features/stream.ts'
import { closeIdleSockets } from './features/transport.ts'

export const name = 'codex-ws'
export const inject = ['llm', 'webServer', 'connection', 'settings']
export { Config } from './host/config.ts'

export function apply(ctx: HostContext, config: unknown) {
  const { eligibleRoutes, runtime } = createRuntime(ctx, config)
  const { routes, preferences, observe } = registerStateRoute(ctx, config, eligibleRoutes)
  const lifetime = new AbortController()
  ctx.effect(() => () => {
    lifetime.abort()
    closeIdleSockets()
  }, 'codex-ws: close provider streams and idle sockets')

  /** Execution-world read path for a file attachment, when one is resolvable. */
  const fileReadPath = (attachment: FileAttachmentRef) => {
    if (attachment === null || typeof attachment !== 'object') return undefined
    try {
      const resolved = ctx.llm.fileReadPath?.(attachment)
      return typeof resolved === 'string' ? resolved : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Use the channel configuration for every model on an eligible route.
   * Registered without `prepend`, so core `llm/stream` listeners (session
   * checkpointing, …) stay outside this veto and keep running.
   */
  ctx.on('llm/stream', (options, next) => {
    const route = routes().find(candidate => candidate.provider === options?.provider)
    if (route === undefined) return next()
    // Fail closed for incomplete overrides or unavailable inherited configuration.
    // Never silently change endpoint, account, or requested transport.
    const { provider, model } = options
    const settings = preferences(provider)
    if (settings.transport === 'sse' && settings.fast === 'disabled') return next()
    const signal = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
    return interceptedStream({ ...options, signal }, () => runtime(route, settings), {
      resolvePath: fileReadPath,
      modelInfo: () => ctx.llm.resolveModelInfo(provider, model, signal),
      profile: route.profile,
      imageLimits: () => route.profile,
      readImage: (ref) => {
        const store = ctx.get('attachments')
        if (!store?.readImageRequest) throw new Error('DSH image attachment service is unavailable')
        return store.readImageRequest(ref, ctx.llm.imageRequestTarget(provider, model, ref), signal)
      },
    }, settings.transport === 'auto' ? observe(options) : undefined)
  })
}
