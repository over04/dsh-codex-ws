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

// Keep DSH's queue authoritative until a successor response actually opens.
// A rejection, disconnect or client tool call must leave the input available.
export function registerSteering(ctx: HostContext, state: ReturnType<typeof registerStateRoute>) {
  const active = new WeakMap<Session, () => void>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'agent/inbox/spliced' && record(event.data).target === 'next-step') active.get(session)?.()
  })
  return (options: GenerateOptions, prefs: ProviderState): Steering | undefined => {
    const { sessionId, provider, model, signal } = options
    if (!prefs.enabled || !prefs.steering || prefs.transport === 'sse' || options.purpose || !sessionId) return
    const agent = ctx.get('agents')?.get(sessionId), session = agent?.session, inbox = agent?.inbox
    if (!agent || !session?.append || !inbox?.remove) return
    const current = () => {
      const selected = agent.model?.current()
      return !signal?.aborted && agent.status === 'running' && agent.session === session &&
        ctx.get('agents')?.get(sessionId) === agent && state.preferences(provider) === prefs &&
        selected?.provider === provider && selected.model === model
    }
    return {
      contains: (id, text) => options.messages.some(message => message.id === id && plain(message)?.text === text),
      listen(offer) {
        if (active.has(session) || !current()) return () => {}
        const check = () => {
          if (!current()) return
          const message = inbox.nextStep[0], input = plain(message)
          if (!input) return
          const submission: Submission = { ...input, commit() {
            const pending = plain(inbox.nextStep.find(item => record(item).id === input.id))
            if (pending?.text !== input.text || signal?.aborted || agent.session !== session) return
            // Persist first. Never discard a message merely on steer.accepted.
            session.append!('user/message', message as Message, { surfaceOp: 'append' })
            inbox.remove!(input.id)
          } }
          offer(submission)
        }
        active.set(session, check)
        check()
        return () => { if (active.get(session) === check) active.delete(session) }
      },
    }
  }
}
