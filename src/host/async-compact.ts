import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary } from '../features/compact.ts'
import { checkpointData } from '../features/checkpoint.ts'
import { fingerprint, poolKey } from '../features/continuation.ts'
import type { Projection } from '../features/responses.ts'
import { promptCacheKey, type TurnRoute } from '../features/routing.ts'
import { mountSocketPool } from '../features/transport.ts'
import { whileActive } from '../features/stream.ts'
import { record, type ActiveTransport, type ProviderState } from '../shared/contracts.ts'
import type { HostContext } from './context.ts'
import type { Settings } from './config.ts'
import type { Session } from './compaction.ts'
import type { Route } from './providers.ts'
import type { registerStateRoute } from './state.ts'
import { pressureRange, manualSelectionTokens } from './pressure.ts'

type Snapshot = { messages: readonly Message[]; tools?: readonly ToolSchema[] }
type Summary = Awaited<ReturnType<typeof remoteSummary>>
interface Candidate {
  provider: string; model: string; prefs: ProviderState; nodes: number[]; digest: string; identity: string
  controller: AbortController; timer: NodeJS.Timeout; result: Promise<Summary | undefined>
}

// A candidate describes exactly one closed prefix. Appending a tail is safe;
// replacing even one message, switching credentials or changing the prompt is not.
function identity(settings: Settings, route: Route, model: string) {
  return fingerprint([poolKey(settings, undefined, route.provider, undefined, model), route.profile,
    settings.persistent, settings.localClock, settings.fast, settings.verbosity, settings.cacheTtl])
}
function digest(session: Session, input: Snapshot) {
  return fingerprint([session.requestHeader()?.config, input.tools, input.messages])
}

export function registerAsyncCompaction(ctx: HostContext, state: ReturnType<typeof registerStateRoute>,
  project: (route: Route, model: string, signal: AbortSignal) => Projection,
  clientFor: (id?: string, abort?: AbortSignal) => { signal: AbortSignal }) {
  const candidates = new Map<Session, Candidate>()
  const drop = (session: Session) => {
    const job = candidates.get(session)
    if (!job) return
    candidates.delete(session)
    clearTimeout(job.timer)
    job.controller.abort()
  }
  ctx.effect(() => {
    const off = state.onChange(provider => {
      for (const [session, job] of candidates) if (provider === job.provider) drop(session)
    })
    return () => { off(); for (const session of candidates.keys()) drop(session) }
  }, 'codex-ws: cancel speculative summaries')
  ctx.on('agent/disposed', ({ agent }) => { if (agent.session) drop(agent.session) })
  ctx.on('session/event', (session, event) => {
    if (!candidates.has(session)) return
    if (['model/selection', 'session/end-seed', 'compaction/end'].includes(event.type) ||
        (event.type === 'turn/end' && record(record(event.data).reason).kind !== 'completed')) drop(session)
  })

  function current(session: Session, job: Candidate) {
    const nodes = session.surface?.nodes, agent = session.id && ctx.get('agents')?.get(session.id)
    const selection = agent && agent.model?.current()
    return agent && agent.session === session && selection && selection.provider === job.provider &&
      selection.model === job.model && state.preferences(job.provider) === job.prefs && nodes &&
      job.nodes.every((seq, i) => nodes[i] === seq) && !job.controller.signal.aborted
  }

  function start(options: GenerateOptions, route: Route, prefs: ProviderState, settings: Settings,
    transport: ActiveTransport, turn: TurnRoute) {
    const { sessionId, provider, model } = options
    if (!sessionId || options.purpose || !prefs.enabled || !prefs.asyncCompact || !prefs.remoteCompact ||
        state.preferences(provider) !== prefs || options.signal?.aborted) return
    const agent = ctx.get('agents')?.get(sessionId), session = agent?.session
    const selected = agent?.model?.current(), header = session?.requestHeader(), nodes = session?.surface?.nodes
    if (!session || !nodes?.length || agent?.status !== 'running' || selected?.provider !== provider ||
        selected.model !== model || header?.config.provider !== provider || header.config.model !== model) return
    const old = candidates.get(session)
    if (old && current(session, old)) return
    drop(session)
    const meter = ctx.get('tokenMeter'), capacity = meter?.contextPressure(session).contextWindow
    if (!meter || !capacity) return
    const price = meter.measure(session)
    const range = pressureRange(session, price, capacity, false, undefined, capacity, 65)
    const messages = range && session.deriveMessages?.()
    if (!messages || messages.length !== nodes.length || range.plan.excessTokens) return
    // An idle compaction retains the last assistant message. Its usage belongs
    // to the OLD window even though it now appears after the checkpoint. Wait
    // for a new sample before spending anything on the replacement window.
    let checkpoint = messages.length - 1
    while (checkpoint >= 0 && !checkpointData(messages[checkpoint])) checkpoint--
    if (checkpoint >= 0 && !messages.some((message, i) => i > checkpoint && message.role === 'assistant' &&
        nodes[i] > nodes[checkpoint])) return
    // A final user input is already committed. This is the exact prefix that
    // compactNow selects if the active generation produces the retained answer.
    const selectionTokens = manualSelectionTokens(session, messages, price)
    if (!selectionTokens) return
    const controller = new AbortController()
    const { signal } = clientFor(sessionId, controller.signal)
    const input = { messages: [...messages], tools: header.tools && [...header.tools] }
    const job: Candidate = { provider, model, prefs, nodes: [...nodes], digest: digest(session, input),
      identity: identity(settings, route, model), controller, timer: setTimeout(() => drop(session), 600_000),
      result: Promise.resolve(undefined) }
    job.timer.unref()
    candidates.set(session, job)
    // Share the cache/turn pin, never the foreground socket, retries or continuation.
    const isolated = mountSocketPool()
    const key = poolKey(settings, sessionId, provider, undefined, promptCacheKey(sessionId, undefined, provider))
    const turnKey = turn.key ?? turn.id
    isolated.pool.sessions.set(key, { provider, sessionId, initialized: true, http: false, turn: { ...turn, key: turnKey } })
    const config = { ...settings, transport, socketPool: isolated.pool, streamMaxRetries: 0, requestMaxRetries: 0,
      unboundedConnectionRetries: false, rememberLocalClock: undefined }
    job.result = Promise.resolve().then(() => {
      signal.throwIfAborted()
      const request = { ...header.config, ...input, sessionId, purpose: 'compaction' as const, signal }
      return remoteSummary(config, request, project(route, model, signal), undefined, turnKey,
        { phase: 'mid_turn', speculative: true, selectionTokens })
    }).catch(() => undefined).finally(isolated.dispose)
  }

  // Only automatic pressure may shrink its selection. Manual regions are never changed.
  function prefixEnd(session: Session, start: number, end: number) {
    const job = candidates.get(session), last = job?.nodes.at(-1)
    const nodes = session.surface?.nodes
    if (!job || !nodes || last === undefined || !current(session, job)) return end
    // The surface is positional, not numerically sorted after checkpoint replacement.
    if (nodes.indexOf(start) >= job.nodes.length || nodes.indexOf(end) < job.nodes.length - 1) return end
    const messages = session.deriveMessages?.().slice(0, job.nodes.length)
    if (!messages || digest(session, { messages, tools: session.requestHeader()?.tools }) !== job.digest) {
      drop(session)
      return end
    }
    return last
  }
  async function take(session: Session, route: Route, model: string, settings: Settings, input: Snapshot, signal: AbortSignal) {
    const job = candidates.get(session)
    if (!job) return
    try {
      if (!current(session, job) || job.identity !== identity(settings, route, model) || job.digest !== digest(session, input)) return
      const result = await whileActive(job.result, signal)
      signal.throwIfAborted()
      if (!current(session, job)) throw Error('预压缩已取消')
      if (!result || job.digest !== digest(session, input)) return
      const block = result.summary[0]
      return { ...result, summary: [{ ...block, codexWs: { ...block.codexWs, prepared: true } }] }
    } finally { if (candidates.get(session) === job) drop(session) }
  }
  return { start, prefixEnd, take }
}
