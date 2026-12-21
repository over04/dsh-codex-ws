import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary } from '../features/compact.ts'
import { whileActive } from '../features/stream.ts'
import type { Projection } from '../features/responses.ts'
import type { HostContext } from './context.ts'
import type { Route } from './providers.ts'
import type { createRuntime } from './runtime.ts'
import type { registerStateRoute } from './state.ts'

interface Session {
  id: GenerateOptions['sessionId']
  seq: number
  eventAt(seq: number): { type: string; data: { compactionId?: string; sourceCommandId?: string } } | undefined
  requestHeader(): { config: Pick<GenerateOptions, 'provider' | 'model' | 'reasoningEffort'> } | undefined
}
interface SummaryInput { messages: readonly Message[]; tools?: readonly ToolSchema[] }
interface Owner { session: Session; options: { provider?: string; model?: string } }
export interface CompactionServices {
  compaction: { summarize(input: SummaryInput, owner: Owner, signal?: AbortSignal): Promise<unknown> }
  toolResultPruner: { pruneSession(session: Session): unknown }
}

/** Both DSH versions dispatch all three triggers through the same instance methods.
 * Shadow only the mounted service (never its prototype); restore its exact descriptor
 * on service reload, and do not undo another plugin’s later decoration. */
function decorate<T extends object, K extends keyof T>(target: T, key: K, method: T[K]) {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value: method, writable: true, configurable: true })
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== method) return
    if (previous) Object.defineProperty(target, key, previous)
    else Reflect.deleteProperty(target, key)
  }
}

export function registerCompaction(
  ctx: HostContext,
  { routes, preferences, compacting }: ReturnType<typeof registerStateRoute>,
  runtime: ReturnType<typeof createRuntime>['runtime'],
  projection: (route: Route, model: string, signal: AbortSignal) => Projection,
  lifetime: AbortSignal,
) {
  let ready = false
  function selected(provider?: string) {
    if (!provider || !preferences(provider).remoteCompact) return
    return routes().find(candidate => candidate.provider === provider)
  }

  ctx.inject?.(['compaction'], scope => {
    const service = scope.get('compaction')
    if (!service || typeof service.summarize !== 'function') return
    scope.effect(() => {
      const native = service.summarize
      const restore = decorate(service, 'summarize', async function (this: typeof service, input, owner, abort) {
        const { session } = owner
        const config = session.requestHeader()?.config
        const { provider, model } = config ?? owner.options
        const route = selected(provider)
        if (!route) return native.call(this, input, owner, abort)
        if (!model) throw Error('Codex 远程压缩缺少模型配置')
        const signal = abort ? AbortSignal.any([abort, lifetime]) : lifetime
        signal.throwIfAborted()
        // DSH appends the start marker just before calling summarize. Manual rows
        // are keyed by command ID, automatic rows by compaction ID.
        const start = session.eventAt(session.seq - 1)
        const id = start?.type === 'compaction/start' ? start.data.sourceCommandId ?? start.data.compactionId : undefined
        const finish = session.id && id ? compacting(session.id, id) : undefined
        try {
          const { settings } = await whileActive(runtime(route, preferences(route.provider)), signal)
          signal.throwIfAborted()
          const options: GenerateOptions = {
            provider: route.provider, model, sessionId: session.id, signal, purpose: 'compaction',
            messages: [...input.messages], tools: input.tools && [...input.tools], reasoningEffort: config?.reasoningEffort,
          }
          return await whileActive(remoteSummary(settings, options, projection(route, model, signal)), signal)
        } finally {
          finish?.()
        }
      })
      ready = true
      return () => { ready = false; restore() }
    }, 'codex-ws: route compact checkpoints')
  })

  ctx.inject?.(['toolResultPruner'], scope => {
    const pruner = scope.get('toolResultPruner')
    if (!pruner || typeof pruner.pruneSession !== 'function') return
    scope.effect(() => {
      const native = pruner.pruneSession
      return decorate(pruner, 'pruneSession', function (this: typeof pruner, session) {
        if (ready && selected(session.requestHeader()?.config.provider)) return { pruned: [], charsRemoved: 0 }
        return native.call(this, session)
      })
    }, 'codex-ws: keep remote tool history intact')
  })
  return () => ready
}
