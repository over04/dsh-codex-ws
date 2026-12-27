import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import { record, validId, type ProviderState } from '../shared/contracts.ts'
import type { Steering, Submission } from '../features/steer.ts'
import type { HostContext } from './context.ts'
import type { Session } from './compaction.ts'
import type { registerStateRoute } from './state.ts'

function plain(value: unknown) {
  const { role, source, content, id } = record(value)
  if (role !== 'user' || record(source).kind !== 'user' || !validId(id) || !Array.isArray(content) ||
      !content.every(block => record(block).type === 'text' && typeof record(block).text === 'string')) return
  const text = content.map(block => block.text).join('')
  if (text.trim()) return { id, text }
}
function identity(value: unknown) {
  const input = plain(value)
  if (!input) return
  const requestId = record(record(value).source).rpcId
  return { ...input, ...(validId(requestId) ? { requestId } : {}) }
}

// Keep DSH's queue authoritative until a successor response actually opens.
// A rejection, disconnect or client tool call must leave the input available.
export function registerSteering(ctx: HostContext, state: Pick<ReturnType<typeof registerStateRoute>, 'preferences' | 'steering'>) {
  const active = new WeakMap<Session, () => void>()
  const committed = new WeakMap<Session, Set<string>>()
  const status = state.steering
  ctx.on('session/event', (session, event) => {
    const sessionId = session.id
    if (event.type === 'model/selection' && sessionId) status?.reset(sessionId)
    if (event.type !== 'agent/inbox/spliced') return
    const { target, inserted, removedCount } = record(event.data)
    if (target === 'next-step') active.get(session)?.()
    if (!sessionId || !Array.isArray(inserted)) return
    for (const message of inserted) {
      const input = identity(message)
      // A send can get here after the stream closed, behind another input, or
      // as a next-turn item. Confirm that exact occurrence as native fallback.
      if (input && (target === 'next-turn' || removedCount || !status?.get(sessionId, input.id))) {
        status?.item(sessionId, { messageId: input.id, requestId: input.requestId, kind: 'fallback' })
      }
    }
  })
  return (options: GenerateOptions, prefs: ProviderState): Steering | undefined => {
    const { sessionId, provider, model, signal } = options
    if (!prefs.enabled || !prefs.steering || prefs.transport === 'sse' || options.purpose || !sessionId) return
    const agent = ctx.get('agents')?.get(sessionId), session = agent?.session, inbox = agent?.inbox
    if (!agent || !session?.append || !inbox?.remove) return
    const owner = {}
    let inFlight: ReturnType<typeof identity>
    let offered: ReturnType<typeof identity>
    let refused = false
    const current = () => {
      const selected = agent.model?.current()
      const channel = state.preferences(provider)
      return !signal?.aborted && agent.status === 'running' && agent.session === session &&
        ctx.get('agents')?.get(sessionId) === agent && channel.enabled && channel.steering && channel.transport === prefs.transport &&
        selected?.provider === provider && selected.model === model
    }
    return {
      contains: (id, text) => options.messages.some(message => message.id === id && plain(message)?.text === text),
      notice({ kind, messageId }) {
        const input = offered?.id === messageId ? offered : inFlight?.id === messageId ? inFlight : undefined
        if (!input) return
        if (kind === 'sent') inFlight = input
        else if (inFlight?.id === messageId) inFlight = undefined
        if (kind === 'fallback') refused = true
        status?.item(sessionId, { messageId, requestId: input.requestId, kind: kind === 'fallback' ? 'fallback' : 'realtime' }, owner)
        if (kind !== 'delivered') status?.ready(sessionId, owner, false)
      },
      listen(offer) {
        if (active.has(session) || !current()) return () => {}
        refused = false
        const check = () => {
          if (!current() || refused || inFlight) { status?.ready(sessionId, owner, false); return }
          const message = inbox.nextStep[0], input = identity(message)
          if (!input || committed.get(session)?.has(input.id)) {
            status?.ready(sessionId, owner, inbox.nextStep.length === 0)
            return
          }
          const submission: Submission = { id: input.id, text: input.text, commit() {
            const pending = plain(inbox.nextStep.find(item => record(item).id === input.id))
            if (pending?.text !== input.text || signal?.aborted || agent.session !== session ||
                ctx.get('agents')?.get(sessionId) !== agent) return false
            const seen = committed.get(session) ?? new Set<string>()
            // Persist first. Never discard a message merely on steer.accepted.
            if (!seen.has(input.id)) {
              session.append!('user/message', message as Message, { surfaceOp: 'append' })
              seen.add(input.id)
              if (seen.size > 64) seen.delete(seen.values().next().value ?? '')
              committed.set(session, seen)
            }
            return inbox.remove!(input.id)
          } }
          offered = input
          offer(submission)
        }
        active.set(session, check)
        status?.begin(sessionId, provider, owner, inbox.nextStep.length === 0)
        check()
        return () => {
          if (active.get(session) !== check) return
          active.delete(session)
          status?.ready(sessionId, owner, false)
        }
      },
    }
  }
}
