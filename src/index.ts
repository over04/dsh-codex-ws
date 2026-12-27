import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { HostContext } from './host/context.ts'
import { createRuntime } from './host/runtime.ts'
import { bindClients } from './host/lifecycle.ts'
import { registerStateRoute } from './host/state.ts'
import { interceptedStream } from './features/stream.ts'
import { mountSocketPool } from './features/transport.ts'
import { registerCompaction } from './host/compaction.ts'
import type { Route } from './host/providers.ts'
import type { Projection } from './features/responses.ts'
import { createVideoStore } from './features/video.ts'
import { allowsVideo, modelSettings } from './shared/contracts.ts'
import { registerVideoPlayback } from './host/video-playback.ts'
import { prepareStartup } from './host/prewarm.ts'
import { registerSteering } from './host/steer.ts'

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
  const { eligibleRoutes, runtime, resetStandardResponses } = createRuntime(ctx, config, sockets.pool)
  registerVideoPlayback(ctx, lifetime.signal, provider => preferences(provider).enabled && routes().some(r => r.provider === provider))
  const state = registerStateRoute(ctx, config, eligibleRoutes, sockets.pool)
  ctx.effect(() => state.onChange((provider, previous, next, model) => {
    if (model && modelSettings(previous, model).responsesLite !== modelSettings(next, model).responsesLite) {
      resetStandardResponses(provider, model)
    }
  }), 'codex-ws: reset fallback when Responses Lite changes')
  const { routes, preferences, observe } = state
  const clientFor = bindClients(ctx, sockets.pool, lifetime.signal, state.resetSession,
    (agent, signal) => prepareStartup(ctx, config, state, runtime, agent, signal))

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

  const videos = createVideoStore((ref, signal) => {
    const store = ctx.get('attachments')
    if (!store?.readFileStream) throw Error('DSH video attachment service is unavailable')
    return store.readFileStream(ref, signal)
  })

  const projection = (route: Route, model: string, signal: AbortSignal): Projection => ({
    resolvePath: fileReadPath,
    modelInfo: () => ctx.llm.resolveModelInfo(route.provider, model, signal),
    profile: route.profile,
    imageLimits: () => route.profile,
    readVideo: allowsVideo(preferences(route.provider), model) ? videos : undefined,
    readImage: (ref) => {
      const store = ctx.get('attachments')
      if (!store?.readImageRequest) throw new Error('DSH image attachment service is unavailable')
      return store.readImageRequest(ref, ctx.llm.imageRequestTarget(route.provider, model, ref), signal)
    },
  })
  const prepare = registerCompaction(ctx, state, runtime, projection, clientFor)
  const steering = registerSteering(ctx, state)

  /**
   * The channel owns transport; each request resolves the selected model's options.
   * Registered without `prepend`, so core `llm/stream` listeners (session
   * checkpointing, …) stay outside this veto and keep running.
   */
  ctx.on('llm/stream', (original, next) => {
    // Off means no projection, checkpoint replay, credentials or network calls by this plugin.
    const { provider, model } = original
    const settings = preferences(provider)
    if (!settings.enabled) return next()
    const route = routes().find(candidate => candidate.provider === provider)
    if (!route) return next()
    // Both supported agent loops always attach toolHistory (even with zero tools).
    // An unrelated unlabelled request using a live Agent's session must not consume its WS.
    const session = original.sessionId && ctx.get?.('agents')?.get(original.sessionId)?.session
    const auxiliary = session && 'toolHistory' in session && !('toolHistory' in original) && !original.purpose
    const options = auxiliary ? { ...original, purpose: 'codex-auxiliary' as const } : original
    const { signal, turnKey } = clientFor(options.sessionId, options.signal)
    const persistent = !options.purpose && state.persistent(route, options.sessionId, model)
    return interceptedStream({ ...options, signal }, () => runtime(route, settings, persistent, model),
      projection(route, model, signal), observe(options),
      !options.purpose && options.sessionId ? state.video(options.sessionId, provider, model) : undefined, turnKey,
      settings.remoteCompact && settings.asyncCompact && !options.purpose
        ? (config, pin) => prepare(options, route, settings, config, pin) : undefined,
      steering({ ...options, signal }, settings), options.signal)
  })
}
