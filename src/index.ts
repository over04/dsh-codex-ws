import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { HostContext } from './host/context.ts'
import { createRuntime } from './host/runtime.ts'
import { registerStateRoute } from './host/state.ts'
import { interceptedStream } from './features/stream.ts'
import { closeIdleSockets } from './features/transport.ts'
import { hasCheckpoint } from './features/checkpoint.ts'
import { registerCompaction } from './host/compaction.ts'
import type { Route } from './host/providers.ts'
import type { Projection } from './features/responses.ts'

export const name = 'codex-ws'
export const inject = ['llm', 'webServer', 'connection', 'settings']
export { Config } from './host/config.ts'

export function apply(ctx: HostContext, config: unknown) {
  const { eligibleRoutes, runtime } = createRuntime(ctx, config)
  const state = registerStateRoute(ctx, config, eligibleRoutes, () => canCompact())
  const { routes, preferences, observe } = state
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

  const projection = ({ provider, profile }: Route, model: string, signal: AbortSignal): Projection => ({
    resolvePath: fileReadPath,
    modelInfo: () => ctx.llm.resolveModelInfo(provider, model, signal),
    profile,
    imageLimits: () => profile,
    readImage: (ref) => {
      const store = ctx.get('attachments')
      if (!store?.readImageRequest) throw new Error('DSH image attachment service is unavailable')
      return store.readImageRequest(ref, ctx.llm.imageRequestTarget(provider, model, ref), signal)
    },
  })
  const canCompact = registerCompaction(ctx, state, runtime, projection, lifetime.signal)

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
    // Existing windows still need lossless replay after the user turns future compaction off.
    if (settings.transport === 'sse' && settings.fast === 'disabled' && !settings.remoteCompact &&
        !options.messages?.some(hasCheckpoint)) return next()
    const signal = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal
    return interceptedStream({ ...options, signal }, () => runtime(route, settings),
      projection(route, model, signal), settings.transport === 'auto' ? observe(options) : undefined)
  })
}
