import type { GenerateOptions, Message, ToolSchema } from '@deepseek-ai/dsh-llm'
import { remoteSummary } from '../features/compact.ts'
import { checkpointData } from '../features/checkpoint.ts'
import { fingerprint, poolKey } from '../features/continuation.ts'
import { buildCreateBody, type Projection } from '../features/responses.ts'
import { hiddenTokens, textTokens } from '../features/retention.ts'
import { mountSocketPool, type ReadyRoute } from '../features/transport.ts'
import { whileActive } from '../features/stream.ts'
import { record, samePreferences, type ActiveTransport, type ProviderState } from '../shared/contracts.ts'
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

// Only splice plain tool/assistant continuation steps after a prepared prefix.
// Attachments or user/system messages fall back to foreground compaction safely.
function plainSuffix(messages: readonly Message[]) {
  return messages.length > 0 && messages.every(message =>
    (message.role === 'assistant' || message.role === 'tool') &&
    Array.isArray(message.content) &&
    message.content.every(block => block.type === 'text' || block.type === 'reasoning' || block.type === 'tool-call'))
}

function splicePreparedSuffix(result: Summary, suffix: readonly Message[], settings: Settings, route: Route,
  model: string, sessionId: GenerateOptions['sessionId'], selectionTokens?: number) {
  const block = result.summary[0]
  const projected = buildCreateBody({ ...settings, localClock: false }, {
    provider: route.provider, model, sessionId, messages: [...suffix],
  }, { transport: settings.transport, profile: route.profile }).body.input
    .filter(item => item.type !== 'additional_tools' && item.role !== 'user')
  if (!projected.length) return
  // The suffix contains no user text. Keep the original visible summary and its source binding.
  const output = [...block.codexWs.output, ...projected]
  if (selectionTokens !== undefined && hiddenTokens(output) + textTokens(block.text) >= selectionTokens) return
  return { ...result, summary: [{ ...block, codexWs: { ...block.codexWs, output, prepared: true as const } }] }
}

// A candidate describes exactly one closed prefix. Appending a tail is safe;
// replacing even one message, switching credentials or changing the prompt is not.
function identity(settings: Settings, route: Route, model: string) {
  return fingerprint([poolKey(settings, undefined, route.provider, undefined, model), route.profile,
    settings.persistent, settings.localClock, settings.fast, settings.verbosity, settings.cacheTtl,
    settings.responsesLite, settings.standardResponses, settings.effort, settings.summary])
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
    const off = state.onChange((provider, _before, _after, model) => {
      for (const [session, job] of candidates) if (provider === job.provider && (!model || job.model === model)) drop(session)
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
      selection.model === job.model && samePreferences(state.preferences(job.provider), job.prefs, job.model) && nodes &&
      job.nodes.every((seq, i) => nodes[i] === seq) && !job.controller.signal.aborted
  }

  function start(options: GenerateOptions, route: Route, prefs: ProviderState, settings: Settings,
    { key, turn, window, contextWindowId }: ReadyRoute) {
    const { sessionId, provider, model } = options
    if (!sessionId || options.purpose || !prefs.enabled || !prefs.asyncCompact || !prefs.remoteCompact ||
        !samePreferences(state.preferences(provider), prefs, model) || options.signal?.aborted) return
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
    const range = pressureRange(session, price, capacity, false, undefined, capacity, prefs.asyncCompactPercent ?? 65)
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
    // Match Codex CompactionRequestTransport::Background (ResponsesHttpExecutor): use
    // HTTP/SSE in auto/sse modes so background compaction never opens a competing WS.
    const isolated = mountSocketPool()
    const turnKey = turn.key ?? turn.id
    isolated.pool.sessions.set(key, {
      provider, sessionId, initialized: true, http: false, turn: { ...turn, key: turnKey }, window, contextWindowId,
    })
    const backgroundTransport: ActiveTransport = prefs.transport === 'websocket' ? 'websocket' : 'sse'
    const config = { ...settings, transport: backgroundTransport, socketPool: isolated.pool, streamMaxRetries: 0, requestMaxRetries: 0,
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
  async function take(session: Session, route: Route, model: string, settings: Settings, input: Snapshot, signal: AbortSignal,
    allowSuffix = false) {
    const job = candidates.get(session)
    if (!job) return
    try {
      if (!current(session, job) || job.identity !== identity(settings, route, model)) return
      const exact = job.digest === digest(session, input)
      const suffix = !exact && allowSuffix && input.messages.length > job.nodes.length &&
        job.digest === digest(session, { messages: input.messages.slice(0, job.nodes.length), tools: input.tools }) &&
        plainSuffix(input.messages.slice(job.nodes.length))
        ? input.messages.slice(job.nodes.length) : undefined
      if (!exact && !suffix) return
      const result = await whileActive(job.result, signal)
      signal.throwIfAborted()
      if (!current(session, job)) throw Error('预压缩已取消')
      if (!result) return
      if (exact) {
        if (job.digest !== digest(session, input)) return
        const block = result.summary[0]
        return { ...result, summary: [{ ...block, codexWs: { ...block.codexWs, prepared: true } }] }
      }
      if (!suffix || job.digest !== digest(session, { messages: input.messages.slice(0, job.nodes.length), tools: input.tools })) return
      const selectionTokens = manualSelectionTokens(session, input.messages, ctx.get('tokenMeter')?.measure(session))
      return splicePreparedSuffix(result, suffix, settings, route, model, session.id, selectionTokens)
    } finally { if (candidates.get(session) === job) drop(session) }
  }
  return { start, prefixEnd, take }
}
