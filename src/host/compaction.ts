import { AsyncLocalStorage } from 'node:async_hooks'
import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary, type CompactionPlan } from '../features/compact.ts'
import { manualSelectionTokens, pressureRange, type Price, type StepInput } from './pressure.ts'
import { whileActive } from '../features/stream.ts'
import type { Projection } from '../features/responses.ts'
import type { HostContext, PresetAgent } from './context.ts'
import type { Route } from './providers.ts'
import type { createRuntime } from './runtime.ts'
import type { registerStateRoute } from './state.ts'
import { decorate } from '../shared/decorate.ts'
import { registerPostTurn } from './post-turn.ts'
import { registerAsyncCompaction } from './async-compact.ts'

export interface Session {
  id: GenerateOptions['sessionId']
  seq: number
  append?(type: 'user/message', message: Message, meta: { surfaceOp: 'append' }): unknown
  surface?: { nodes: readonly number[] }
  eventAt(seq: number): { type: string; data: {
    compactionId?: string; sourceCommandId?: string; turn?: number | null; step?: number; message?: Message
  } } | undefined
  requestHeader(): { config: Pick<GenerateOptions, 'provider' | 'model' | 'reasoningEffort' | 'maxTokens' | 'temperature'>; tools?: readonly ToolSchema[] } | undefined
  deriveMessages?(): readonly Message[]
  deriveEventMessage?(event: NonNullable<ReturnType<Session['eventAt']>>): Message | null
}
interface SummaryInput { messages: readonly Message[]; tools?: readonly ToolSchema[] }
interface Owner { session: Session; options: { provider?: string; model?: string }; model?: PresetAgent['model'] }
type Header = NonNullable<ReturnType<Session['requestHeader']>>
export interface CompactionServices {
  compaction: {
    summarize(input: SummaryInput, owner: Owner, signal?: AbortSignal): Promise<unknown>
    compactNow?(agent: PresetAgent, signal: AbortSignal): Promise<unknown>
    compactIfNeeded?(owner: Owner, trigger: 'pressure' | 'context-overflow', signal: AbortSignal): Promise<unknown>
    compactRegion?(start: number, end: number, owner: Owner, signal?: AbortSignal): Promise<unknown>
    compactPressure?(owner: Owner, header: Header, signal: AbortSignal, switching: boolean): Promise<unknown>
  }
  toolResultPruner: { pruneSession(session: Session): unknown }
  tokenMeter: {
    contextPressure(session: Session): { contextWindow?: number }
    measure(session: Session, header?: Header): Price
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
  state: ReturnType<typeof registerStateRoute>,
  runtime: ReturnType<typeof createRuntime>['runtime'],
  projection: (route: Route, model: string, signal: AbortSignal) => Projection,
  clientFor: (sessionId?: string, abort?: AbortSignal) => { signal: AbortSignal; turnKey?: string },
) {
  const { routes, preferences, persistent, compacting } = state
  const prepared = registerAsyncCompaction(ctx, state, projection, clientFor)
  function selected(provider: string | undefined, session: Session, owner?: Owner) {
    if (!provider) return
    const prefs = preferences(provider)
    if (!prefs.enabled || !prefs.remoteCompact) return
    // The last request header can still name the previous provider after a switch.
    const step = pending.getStore()
    const current = (step?.id === session.id ? step?.provider : undefined) ?? owner?.model?.current()?.provider ??
      (session.id ? ctx.get('agents')?.get(session.id)?.model?.current()?.provider : undefined) ?? owner?.options?.provider
    if (current && current !== provider) return
    return routes().find(candidate => candidate.provider === provider)
  }

  // Pre-step runs before claimed user input is committed. Count it for the trigger,
  // but never append it to the old window. Preset engines are shared between agents.
  const pending = new AsyncLocalStorage<StepInput>()
  const plans = new AsyncLocalStorage<{ id: string; plan: CompactionPlan; turnKey?: string }>()
  ctx.on('agent/pre-step', ({ agent, step, messages, modelSelection }, next) => {
    const prior = agent.session?.requestHeader?.()?.config.provider
    if (!prior) return next()
    const prefs = preferences(prior)
    if (!prefs.enabled || !prefs.remoteCompact) return next()
    const provider = modelSelection?.provider ?? agent.model?.current()?.provider
    return pending.run({ id: agent.session?.id, provider, step, messages }, next)
  }, { prepend: true })
  ctx.effect(() => () => { pending.disable(); plans.disable() }, 'codex-ws: release compaction scopes')

  const mounted = new WeakSet<Engine>()
  registerPostTurn(ctx, state, (agent, id, signal, turnKey) => {
    const service = ctx.get('agentPresets')?.serviceFor(agent, 'compaction') ?? ctx.get('compaction')
    const engine = instance(service)
    const compactNow = service?.compactNow
    if (engine && compactNow && mounted.has(engine)) {
      return plans.run({ id, plan: { phase: 'post_turn' }, turnKey }, () => compactNow.call(service, agent, signal))
    }
  })

  function wrapEngine(service: Engine) {
    const restore = wrapSummary(service)
    mounted.add(service)
    const restoreSummary = () => { mounted.delete(service); restore() }
    const { compactIfNeeded, compactRegion, compactPressure } = service
    if (typeof compactIfNeeded !== 'function' || typeof compactRegion !== 'function') return restoreSummary
    const restoreTrigger = decorate(service, 'compactIfNeeded', function (this: Engine, owner, trigger, signal) {
      const { session } = owner
      const native = () => compactIfNeeded.call(this, owner, trigger, signal)
      if (!session.id || !selected(session.requestHeader()?.config.provider, session, owner)) return native()
      signal.throwIfAborted()
      const meter = ctx.get('tokenMeter')
      const capacity = meter?.contextPressure?.(session).contextWindow
      if (!meter || !capacity) return native()
      const step = pending.getStore()
      const range = pressureRange(session, meter.measure(session), capacity, trigger === 'context-overflow',
        step?.id === session.id ? step : undefined)
      if (range === undefined) return native()
      if (range === null) return Promise.resolve(null)
      const end = prepared.prefixEnd(session, range.start, range.end)
      return plans.run({ id: session.id, plan: range.plan }, () =>
        compactRegion.call(this, range.start, end, owner, signal))
    })
    // DSH dispatches a model switch directly to compactPressure, bypassing compactIfNeeded.
    // Price the threshold against the destination, but send the source model's original prefix.
    const restoreSwitch = typeof compactPressure === 'function' ? decorate(service, 'compactPressure',
      async function (this: Engine, owner, header, signal, switching) {
        const native = () => compactPressure.call(this, owner, header, signal, switching)
        const { session } = owner
        const previous = session.requestHeader()?.config
        const { provider, model } = header.config
        if (!switching || !session.id || !previous || provider !== previous.provider || !selected(provider, session, owner)) return native()
        const meter = ctx.get('tokenMeter')
        const capacity = meter?.contextPressure?.(session).contextWindow
        if (!meter || !capacity) return native()
        const seq = session.seq
        const target = (await ctx.llm.resolveModelInfo(provider, model, signal)).context?.contextWindow
        signal.throwIfAborted()
        if (session.seq !== seq) throw Error('切换模型期间会话已变化，保留原窗口')
        if (!target) return native()
        const step = pending.getStore()
        const price = meter.measure(session, header)
        const range = pressureRange(session, price, capacity, false,
          step?.id === session.id ? step : { step: 1, messages: [] }, target)
        if (range === undefined) return native()
        if (range === null) {
          if (price.totalTokens >= target) throw Error('目标模型窗口不足，当前历史没有完整的可压缩区间')
          return null
        }
        return plans.run({ id: session.id, plan: range.plan }, () =>
          compactRegion.call(this, range.start, range.end, owner, signal))
      }) : undefined
    return () => { restoreSwitch?.(); restoreTrigger(); restoreSummary() }
  }

  function wrapSummary(service: Engine) {
    const native = service.summarize
    return decorate(service, 'summarize', async function (this: Engine, input, owner, abort) {
      const { session } = owner
      const config = session.requestHeader()?.config
      const { provider, model } = config ?? owner.options
      const route = selected(provider, session, owner)
      const scope = plans.getStore()
      const postTurn = scope?.id === session.id && scope?.plan.phase === 'post_turn'
      if (postTurn && (!route || !preferences(route.provider).postTurnCompactPercent)) throw Error('轮末自动压缩已取消')
      if (!route) return native.call(this, input, owner, abort)
      if (!model) throw Error('Codex 远程压缩缺少模型配置')
      const { signal, turnKey } = clientFor(session.id, abort)
      signal.throwIfAborted()
      // DSH appends the start marker just before calling summarize. Manual rows
      // are keyed by command ID, automatic rows by compaction ID.
      const start = session.eventAt(session.seq - 1)
      const id = start?.type === 'compaction/start' ? start.data.sourceCommandId ?? start.data.compactionId : undefined
      const idleStart = start?.type === 'compaction/start' && start.data.turn === null
      const manual = idleStart && !postTurn
      const answer = idleStart ? retainedAnswer(session, input) : undefined
      const finish = session.id && id ? compacting(session.id, route.provider, id) : undefined
      try {
        const { settings } = await whileActive(runtime(route, preferences(route.provider), persistent(route, session.id, model), model), signal)
        signal.throwIfAborted()
        const candidate = await prepared.take(session, route, model, settings, input, signal, postTurn)
        if (candidate) return candidate
        signal.throwIfAborted()
        const options: GenerateOptions = {
          provider: route.provider, model, sessionId: session.id, signal, purpose: 'compaction',
          messages: [...input.messages], tools: input.tools && [...input.tools], reasoningEffort: config?.reasoningEffort,
          maxTokens: config?.maxTokens, temperature: config?.temperature,
        }
        const plan: CompactionPlan = idleStart ? { phase: postTurn ? 'post_turn' : 'standalone_turn',
          selectionTokens: manualSelectionTokens(session, input.messages, ctx.get('tokenMeter')?.measure(session)),
        } : scope && scope.id === session.id ? scope.plan : { phase: 'pre_turn' }
        const routeTurnKey = manual ? undefined : (postTurn ? scope?.turnKey ?? turnKey : turnKey)
        return await whileActive(remoteSummary(settings, options, projection(route, model, signal), answer,
          routeTurnKey, plan), signal)
      } finally {
        finish?.()
      }
    })
  }

  function wrapPruner(pruner: Pruner) {
    const native = pruner.pruneSession
    return decorate(pruner, 'pruneSession', function (this: Pruner, session) {
      if (selected(session.requestHeader()?.config.provider, session)) return { pruned: [], charsRemoved: 0 }
      return native.call(this, session)
    })
  }

  // Flat compositions provide both services in the host realm.
  ctx.inject?.(['compaction'], scope => {
    const engine = instance(scope.get('compaction'))
    if (typeof engine?.summarize !== 'function') return
    scope.effect(() => wrapEngine(engine), 'codex-ws: route host compaction')
    scope.inject?.(['toolResultPruner'], child => {
      const pruner = instance(child.get('toolResultPruner'))
      if (typeof pruner?.pruneSession !== 'function') return
      child.effect(() => wrapPruner(pruner), 'codex-ws: keep remote tool history intact')
    })
  })

  // In Web, even agent.ctx.get() sees the host, not the isolated preset group.
  ctx.inject?.(['agents', 'agentPresets'], scope => {
    bindPresetServices(scope, (engine, pruner) => {
      const restore = wrapEngine(engine)
      const restorePruner = typeof pruner?.pruneSession === 'function' ? wrapPruner(pruner) : undefined
      return () => { restorePruner?.(); restore() }
    })
  })
  return prepared.start
}
