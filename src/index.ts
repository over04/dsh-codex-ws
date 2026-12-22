import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { HostContext } from './host/context.ts'
import { createRuntime } from './host/runtime.ts'
import { registerStateRoute } from './host/state.ts'
import { interceptedStream } from './features/stream.ts'
import { mountSocketPool } from './features/transport.ts'
import { hasCheckpoint } from './features/checkpoint.ts'
import { registerCompaction } from './host/compaction.ts'
import type { Route } from './host/providers.ts'
import type { Projection } from './features/responses.ts'

export const name = 'codex-ws'
export const inject = ['llm', 'webServer', 'connection', 'settings']
export { Config } from './host/config.ts'

export function apply(ctx: HostContext, config: unknown) {
  // Cordis 4.1 exposes ctx.root, 4.2 uses Context.root (a global symbol).
  const root: unknown = Reflect.get(ctx, Symbol.for('cordis.root')) ?? ('root' in ctx ? ctx.root : undefined)
  const sockets = mountSocketPool(root && typeof root === 'object' ? root : undefined)
  const lifetime = new AbortController()
  ctx.effect(() => () => {
    lifetime.abort()
    sockets.dispose()
  }, 'codex-ws: abort streams and release conversation sockets')
  const { eligibleRoutes, runtime } = createRuntime(ctx, config, sockets.pool)
  const state = registerStateRoute(ctx, config, eligibleRoutes, sockets.pool)
  const { routes, preferences, observe } = state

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
  registerCompaction(ctx, state, runtime, projection, lifetime.signal)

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
