import type { HostContext, PresetAgent } from './context.ts'
import type { Session } from './compaction.ts'
import type { registerStateRoute } from './state.ts'
import { record } from '../shared/contracts.ts'
import { turnKey } from '../features/routing.ts'
import { pressureRange } from './pressure.ts'
import { whileActive } from '../features/stream.ts'

function completedTurnKey(session: Session, id: string, turn: unknown, hasBoundary: boolean) {
  if (hasBoundary && typeof turn === 'number') {
    for (let seq = session.seq - 1; seq >= 0; seq--) {
      const entry = session.eventAt(seq)
      if (entry?.type === 'turn/start' && entry.data.turn === turn) return `${id}:${seq}`
    }
  }
  const messages = session.deriveMessages?.()
  return messages ? turnKey(messages) : undefined
}

// Only a new, successful turn can schedule work. No polling or resuming old
// histories. DSH compactNow owns idle admission, the log lock and durable commit.
export function registerPostTurn(ctx: HostContext, state: ReturnType<typeof registerStateRoute>,
  compact: (agent: PresetAgent, id: string, signal: AbortSignal, turnKey?: string) => Promise<unknown> | undefined) {
  const jobs = new Map<Session, { provider: string; model: string; controller: AbortController }>()
  ctx.effect(() => {
    const unsubscribe = state.onChange((provider, _before, _after, model) => {
      for (const job of jobs.values()) if (job.provider === provider && (!model || model === job.model)) job.controller.abort()
    })
    return () => {
      unsubscribe()
      for (const job of jobs.values()) job.controller.abort()
      jobs.clear()
    }
  }, 'codex-ws: cancel idle compaction')

  ctx.on('session/event', (session, event) => {
    const job = jobs.get(session)
    if (job && ['agent/inbox/spliced', 'model/selection', 'turn/start', 'session/end-seed', 'request/header'].includes(event.type)) {
      job.controller.abort()
    }
    if (event.type !== 'turn/end' || record(record(event.data).reason).kind !== 'completed') return
    const id = session.id, config = session.requestHeader?.()?.config
    if (!id || !config) return
    const { provider, model } = config
    const prefs = state.preferences(provider), threshold = prefs.postTurnCompactPercent
    if (!prefs.enabled || !prefs.remoteCompact || !threshold) return
    const agents = ctx.get('agents'), agent = agents?.get(id)
    if (!agents || !agent || agent.session !== session || agent.inbox?.nextStep.length || agent.inbox?.nextTurn.length) return
    const last = session.surface?.nodes.at(-1)
    const answer = last === undefined ? undefined : session.eventAt(last)
    const turnNumber = record(event.data).turn
    if (answer?.type !== 'assistant/message' || answer.data.turn !== turnNumber) return
    const source = record(answer.data.message?.source)
    if (source.provider !== provider || source.model !== model || !record(record(source.replayState).response).codexWsPath) return
    const routeTurnKey = completedTurnKey(session, id, turnNumber, typeof agents.turnBoundaryOf === 'function')
    const controller = new AbortController()
    job?.controller.abort()
    jobs.set(session, { provider, model, controller })
    const run = async () => {
      if (controller.signal.aborted) return
      if (agent.whenIdle) await whileActive(agent.whenIdle(), controller.signal)
      const current = agent.model?.current()
      if (controller.signal.aborted || agents.get(id) !== agent || agent.session !== session || agent.status !== 'idle' ||
          current?.provider !== provider || current.model !== model || agent.inbox?.nextStep.length || agent.inbox?.nextTurn.length ||
          session.surface?.nodes.at(-1) !== last ||
          !state.routes().some(route => route.provider === provider)) return
      const meter = ctx.get('tokenMeter'), capacity = meter?.contextPressure(session).contextWindow
      if (!meter || !capacity || !pressureRange(session, meter.measure(session), capacity, false, undefined, capacity, threshold)) return
      await compact(agent, id, controller.signal, routeTurnKey)
    }
    // Leave synchronous session observers before acquiring maintenance. New input
    // cancels the in-flight remote call so it can immediately take the next turn.
    setImmediate(() => {
      void run().catch(() => { /* DSH records a failed bracket; keep the delivered answer. */ }).finally(() => {
        if (jobs.get(session)?.controller === controller) jobs.delete(session)
      })
    })
  })
}
