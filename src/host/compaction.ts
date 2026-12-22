import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary } from '../features/compact.ts'
import { whileActive } from '../features/stream.ts'
import type { Projection } from '../features/responses.ts'
import type { HostContext, PresetAgent } from './context.ts'
import type { Route } from './providers.ts'
import type { createRuntime } from './runtime.ts'
import type { registerStateRoute } from './state.ts'

interface Session {
  id: GenerateOptions['sessionId']
  seq: number
  eventAt(seq: number): { type: string; data: { compactionId?: string; sourceCommandId?: string; turn?: number | null } } | undefined
  requestHeader(): { config: Pick<GenerateOptions, 'provider' | 'model' | 'reasoningEffort' | 'maxTokens' | 'temperature'> } | undefined
  deriveMessages?(): readonly Message[]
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

type Engine = CompactionServices['compaction']
type Pruner = CompactionServices['toolResultPruner']

// Manual /compact keeps at least one surface node. Only offer a single completed
// assistant turn as a WS continuation candidate, never an arbitrary retained range.
function retainedAnswer(session: Session, input: SummaryInput) {
  const history = session.deriveMessages?.()
  if (!history || history.length !== input.messages.length + 1 ||
      !input.messages.every((message, index) => message === history[index])) return
  const last = history.at(-1)
  if (last?.role === 'assistant' && last.content.every(b => b.type === 'text' || b.type === 'reasoning')) return last
}

// Cordis may return a new caller proxy on each serviceFor() lookup.
const original = Symbol.for('cordis.original')
function instance<T extends object>(service: T | undefined): T | undefined {
  return (service as T & { [original]?: T } | undefined)?.[original] ?? service
}

/** A preset revision owns one isolated service pair, shared by its live Agents. */
function bindPresetServices(scope: HostContext, attach: (engine: Engine, pruner?: Pruner) => () => void) {
  const agents = scope.get('agents')
  const presets = scope.get('agentPresets')
  if (!agents || !presets) return
  const bindings = new Map<PresetAgent, Engine>()
  const mounted = new Map<Engine, { users: number; restore: () => void }>()

  function release(agent: PresetAgent) {
    const engine = bindings.get(agent)
    if (!engine) return
    bindings.delete(agent)
    const entry = mounted.get(engine)!
    if (--entry.users === 0) {
      mounted.delete(engine)
      entry.restore()
    }
  }

  const bind = (agent: PresetAgent) => {
    const engine = instance(presets.serviceFor(agent, 'compaction'))
    if (engine === bindings.get(agent)) return
    release(agent)
    if (typeof engine?.summarize !== 'function') return
    let entry = mounted.get(engine)
    if (!entry) {
      const pruner = instance(presets.serviceFor(agent, 'toolResultPruner'))
      entry = { users: 0, restore: attach(engine, pruner) }
      mounted.set(engine, entry)
    }
    entry.users++
    bindings.set(agent, engine)
  }

  scope.effect(() => () => {
    for (const entry of mounted.values()) entry.restore()
    mounted.clear()
    bindings.clear()
  }, 'codex-ws: release preset compaction services')
  scope.on('agent/created', ({ agent }) => bind(agent))
  scope.on('agent/disposed', ({ agent }) => release(agent))
  scope.on('agent-preset/selected', id => {
    const agent = agents.get(id)
    if (agent) bind(agent)
  })
  for (const agent of agents.list()) bind(agent)
}

export function registerCompaction(
  ctx: HostContext,
  { routes, preferences, persistent, compacting }: ReturnType<typeof registerStateRoute>,
  runtime: ReturnType<typeof createRuntime>['runtime'],
  projection: (route: Route, model: string, signal: AbortSignal) => Projection,
  lifetime: AbortSignal,
) {
  function selected(provider?: string) {
    if (!provider) return
    const prefs = preferences(provider)
    if (!prefs.enabled || !prefs.remoteCompact) return
    return routes().find(candidate => candidate.provider === provider)
  }

  function wrapSummary(service: Engine) {
    const native = service.summarize
    return decorate(service, 'summarize', async function (this: Engine, input, owner, abort) {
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
      const answer = start?.type === 'compaction/start' && start.data.turn === null ? retainedAnswer(session, input) : undefined
      const finish = session.id && id ? compacting(session.id, id) : undefined
      try {
        const { settings } = await whileActive(runtime(route, preferences(route.provider), persistent(route, session.id, model)), signal)
        signal.throwIfAborted()
        const options: GenerateOptions = {
          provider: route.provider, model, sessionId: session.id, signal, purpose: 'compaction',
          messages: [...input.messages], tools: input.tools && [...input.tools], reasoningEffort: config?.reasoningEffort,
          maxTokens: config?.maxTokens, temperature: config?.temperature,
        }
        return await whileActive(remoteSummary(settings, options, projection(route, model, signal), answer), signal)
      } finally {
        finish?.()
      }
    })
  }

  function wrapPruner(pruner: Pruner) {
    const native = pruner.pruneSession
    return decorate(pruner, 'pruneSession', function (this: Pruner, session) {
      if (selected(session.requestHeader()?.config.provider)) return { pruned: [], charsRemoved: 0 }
      return native.call(this, session)
    })
  }

  // Flat compositions provide both services in the host realm.
  ctx.inject?.(['compaction'], scope => {
    const engine = instance(scope.get('compaction'))
    if (typeof engine?.summarize !== 'function') return
    scope.effect(() => wrapSummary(engine), 'codex-ws: route host compaction')
    scope.inject?.(['toolResultPruner'], child => {
      const pruner = instance(child.get('toolResultPruner'))
      if (typeof pruner?.pruneSession !== 'function') return
      child.effect(() => wrapPruner(pruner), 'codex-ws: keep remote tool history intact')
    })
  })

  // In Web, even agent.ctx.get() sees the host, not the isolated preset group.
  ctx.inject?.(['agents', 'agentPresets'], scope => {
    bindPresetServices(scope, (engine, pruner) => {
      const restore = wrapSummary(engine)
      const restorePruner = typeof pruner?.pruneSession === 'function' ? wrapPruner(pruner) : undefined
      return () => { restorePruner?.(); restore() }
    })
  })
}
