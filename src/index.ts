import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { HostContext } from './host/context.ts'
import { TARGET_PROVIDER } from './host/config.ts'
import { eligibleRequest } from './host/providers.ts'
import { createRuntime } from './host/runtime.ts'
import { createToggles, registerStateRoute } from './host/state.ts'
import { interceptedStream } from './features/stream.ts'
import { closeIdleSockets } from './features/transport.ts'

export const name = 'codex-ws'
export const inject = ['llm', 'webServer', 'connection', 'settings']
export { Config } from './host/config.ts'

export function apply(ctx: HostContext, config: unknown) {
  const { state, persist } = createToggles()
  const { eligibleRoutes, routeProfile, runtimeSync, runtime, publicState } = createRuntime(ctx, config, state)
  ctx.effect(() => closeIdleSockets, 'codex-ws: close idle sockets')
  registerStateRoute(ctx, publicState, persist)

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
   * Take the openai provider over the Codex-style transport while WS is on.
   * Registered without `prepend`, so core `llm/stream` listeners (session
   * checkpointing, …) stay outside this veto and keep running.
   */
  ctx.on('llm/stream', (options, next) => {
    const route = options?.provider === TARGET_PROVIDER
      ? { provider: TARGET_PROVIDER, entry: undefined }
      : eligibleRequest(eligibleRoutes(), options)
    if (route === undefined) return next()
    const { transport, fast } = runtimeSync()
    if (transport === 'sse' && !fast) return next()
    // Fail closed for incomplete overrides or unavailable inherited configuration.
    // Never silently change endpoint, account, or requested transport.
    const { provider, model, signal } = options
    return interceptedStream(options, () => runtime(route), {
      resolvePath: fileReadPath,
      modelInfo: () => ctx.llm.resolveModelInfo(provider, model, signal),
      imageLimits: () => routeProfile(route.entry ?? ctx.llm.listConfigurableProviders?.().find((p) => p.provider === provider)),
      readImage: (ref) => {
        const store = ctx.get('attachments')
        if (!store?.readImageRequest) throw new Error('DSH image attachment service is unavailable')
        return store.readImageRequest(ref, ctx.llm.imageRequestTarget(provider, model, ref), signal)
      },
    })
  })
}
