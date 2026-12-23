import { AsyncLocalStorage } from 'node:async_hooks'
import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary } from '../features/compact.ts'
import { whileActive } from '../features/stream.ts'
import type { Projection } from '../features/responses.ts'
import type { HostContext, PresetAgent } from './context.ts'
import type { Route } from './providers.ts'
import type { createRuntime } from './runtime.ts'
import type { registerStateRoute } from './state.ts'
import { decorate } from '../shared/decorate.ts'

interface Session {
  id: GenerateOptions['sessionId']
  seq: number
  surface?: { nodes: readonly number[] }
  eventAt(seq: number): { type: string; data: {
    compactionId?: string; sourceCommandId?: string; turn?: number | null; step?: number; message?: Message
  } } | undefined
  requestHeader(): { config: Pick<GenerateOptions, 'provider' | 'model' | 'reasoningEffort' | 'maxTokens' | 'temperature'> } | undefined
  deriveMessages?(): readonly Message[]
}
interface SummaryInput { messages: readonly Message[]; tools?: readonly ToolSchema[] }
interface Owner { session: Session; options: { provider?: string; model?: string } }
export interface CompactionServices {
  compaction: {
    summarize(input: SummaryInput, owner: Owner, signal?: AbortSignal): Promise<unknown>
    compactIfNeeded?(owner: Owner, trigger: 'pressure' | 'context-overflow', signal: AbortSignal): Promise<unknown>
    compactRegion?(start: number, end: number, owner: Owner, signal?: AbortSignal): Promise<unknown>
  }
  toolResultPruner: { pruneSession(session: Session): unknown }
  tokenMeter: {
    contextPressure(session: Session): { contextWindow?: number }
    measure(session: Session): { totalTokens: number }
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

// Only extend a pressure-selected prefix through a completed tool step. Let DSH
// validate and replace that exact span, so a checkpoint never duplicates its tail.
function pressureEnd(session: Session, start: number, end: number) {
  const nodes = session.surface?.nodes
  const last = nodes?.at(-1)
  if (!nodes || last === undefined || last === end) return end
  const first = session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
  const cut = nodes.indexOf(end)
  if (start !== nodes[first] || cut < first) return end
  const step = session.eventAt(session.seq - 1)
  const tail = session.eventAt(last)
  if (step?.type !== 'step/end' || tail?.type !== 'tool/result' || step.data.turn == null ||
      step.data.step == null || step.data.turn !== tail.data.turn || step.data.step !== tail.data.step) return end

  const pending = new Set<string>()
  for (const seq of nodes.slice(cut + 1)) {
    const event = session.eventAt(seq)
    const message = event?.data.message
    if (event?.type === 'assistant/message') {
      if (message?.role !== 'assistant') return end
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        if (pending.has(block.id)) return end
        pending.add(block.id)
      }
    } else if (event?.type === 'tool/result') {
      if (message?.role !== 'tool' || !pending.delete(message.toolCallId)) return end
    }
  }
  return pending.size ? end : last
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
  clientFor: (sessionId?: string, abort?: AbortSignal) => { signal: AbortSignal; turnKey?: string },
) {
  function selected(provider?: string) {
    if (!provider) return
    const prefs = preferences(provider)
    if (!prefs.enabled || !prefs.remoteCompact) return
    return routes().find(candidate => candidate.provider === provider)
  }

  // Several agents share this service. Scope the pressure marker to its own async
  // call chain, never an explicit compactRegion, manual /compact or overflow retry.
  function wrapEngine(service: Engine) {
    const restoreSummary = wrapSummary(service)
    const { compactIfNeeded, compactRegion } = service
    if (typeof compactIfNeeded !== 'function' || typeof compactRegion !== 'function') return restoreSummary
    const pressure = new AsyncLocalStorage<{ id: string; seq: number }>()
    const restoreTrigger = decorate(service, 'compactIfNeeded', function (this: Engine, owner, trigger, signal) {
      const { id, seq } = owner.session
      if (!id || trigger !== 'pressure') return compactIfNeeded.call(this, owner, trigger, signal)
      return pressure.run({ id, seq }, () => compactIfNeeded.call(this, owner, trigger, signal))
    })
    const restoreRegion = decorate(service, 'compactRegion', function (this: Engine, start, end, owner, signal) {
      const scope = pressure.getStore()
      const { session } = owner
      if (scope && scope.id === session.id && scope.seq === session.seq) {
        const config = session.requestHeader()?.config
        if (config && selected(config.provider)) {
          // A large final tool result can already be over the limit. In that case
          // keep the host's shorter range instead of requesting another overflow.
          const meter = ctx.get('tokenMeter')
          const capacity = meter?.contextPressure?.(session).contextWindow
          if (meter && capacity && meter.measure(session).totalTokens + (config.maxTokens ?? 0) < capacity) {
            end = pressureEnd(session, start, end)
          }
        }
      }
      return compactRegion.call(this, start, end, owner, signal)
    })
    return () => { restoreRegion(); restoreTrigger(); restoreSummary(); pressure.disable() }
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
      const { signal, turnKey } = clientFor(session.id, abort)
      signal.throwIfAborted()
      // DSH appends the start marker just before calling summarize. Manual rows
      // are keyed by command ID, automatic rows by compaction ID.
      const start = session.eventAt(session.seq - 1)
      const id = start?.type === 'compaction/start' ? start.data.sourceCommandId ?? start.data.compactionId : undefined
      const manual = start?.type === 'compaction/start' && start.data.turn === null
      const answer = manual ? retainedAnswer(session, input) : undefined
      const finish = session.id && id ? compacting(session.id, id) : undefined
      try {
        const { settings } = await whileActive(runtime(route, preferences(route.provider), persistent(route, session.id, model)), signal)
        signal.throwIfAborted()
        const options: GenerateOptions = {
          provider: route.provider, model, sessionId: session.id, signal, purpose: 'compaction',
          messages: [...input.messages], tools: input.tools && [...input.tools], reasoningEffort: config?.reasoningEffort,
          maxTokens: config?.maxTokens, temperature: config?.temperature,
        }
        return await whileActive(remoteSummary(settings, options, projection(route, model, signal), answer, manual ? undefined : turnKey), signal)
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
}
