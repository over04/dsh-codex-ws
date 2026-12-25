import { record, type Fields } from '../shared/contracts.ts'
import { fingerprint } from './continuation.ts'
import { eventUsage, nonempty, terminalType, type CreateBody, type ResponseEvent } from './wire.ts'

export interface Submission { id: string; text: string; commit(): void }
export interface Steering {
  listen(offer: (input: Submission) => void): () => void
  contains(id: string, text: string): boolean
}
export interface QueuedSteer { responseId: string; steerId: string; messageId: string; digest: string }

// A pending steer is prepended by the server on this socket only. Keep the
// canonical full input intact for reconnect/SSE and remove exactly one proven echo.
export function withPending(body: CreateBody, pending: QueuedSteer, source?: Steering) {
  if (body.previous_response_id !== pending.responseId || !source ||
      !body.input.some(item => item.type === 'function_call_output')) return
  const matches = body.input.filter(item => item.role === 'user' && Array.isArray(item.content) &&
    item.content.length === 1 && item.content[0].type === 'input_text' && typeof item.content[0].text === 'string' &&
    fingerprint(item.content[0].text) === pending.digest && source.contains(pending.messageId, item.content[0].text))
  if (matches.length !== 1) return
  return { ...body, input: body.input.filter(item => item !== matches[0]) }
}

const boundaries = new WeakSet<object>()
export const isBoundary = (event: Fields) => boundaries.has(event)

/** One in-flight submission per response. A second arrival waits in the native inbox. */
export function steeringExchange(source: Steering, send: (frame: string) => boolean) {
  let detach: (() => void) | undefined
  let submitted: Submission | undefined, accepted: string | undefined, target: string | undefined
  let waiting: ResponseEvent | undefined, hasCall = false
  const close = () => { detach?.(); detach = undefined }
  const state = {
    close, pending: undefined as QueuedSteer | undefined, retire: false,
    get awaitingSuccessor() { return !!waiting },
    get heldUsage() { return waiting && eventUsage(waiting) },
    // A boundary is not a terminal event for the outer DSH stream. It finishes
    // the old response's blocks and advances usage before indices start at zero.
    handle(event: ResponseEvent): ResponseEvent[] {
      const response = record(event.response), steer = record(event.steer)
      if (event.type === 'response.created') {
        const id = nonempty(response.id)
        const frames: ResponseEvent[] = []
        if (waiting) {
          if (!id || id === target || !submitted || !accepted ||
              (response.previous_response_id != null && response.previous_response_id !== target)) throw Error('Unexpected steering successor')
          const boundary = { ...waiting, type: 'codex-ws/steered' }
          boundaries.add(boundary)
          frames.push(boundary)
          submitted.commit()
          waiting = undefined; accepted = undefined; submitted = undefined; target = undefined; hasCall = false
        }
        if (id && !target) {
          target = id
          detach = source.listen(input => {
            if (submitted || waiting) return
            const frame = JSON.stringify({ type: 'response.steer', previous_response_id: id, input: input.text })
            if (send(frame)) submitted = input
          })
        }
        return [...frames, event]
      }
      if (event.type === 'response.steer.accepted') {
        if (submitted && target === steer.previous_response_id && !accepted) accepted = nonempty(steer.id)
        return []
      }
      if (event.type === 'response.steer.failed' || (submitted && event.type === 'error' &&
          ['steering_not_supported', 'too_many_pending_steers', 'response_not_found'].includes(String(record(event.error).code)))) {
        if (!submitted || (steer.previous_response_id && steer.previous_response_id !== target) ||
            (accepted && steer.id !== accepted)) return []
        close()
        submitted = undefined; accepted = undefined
        if (!waiting) return []
        const saved = waiting
        waiting = undefined
        return [saved]
      }
      if (event.type === 'response.steer.pending') return []
      if (record(event.item).type === 'function_call') hasCall = true
      const terminal = terminalType(event)
      if (terminal) {
        close()
        if (submitted && target && accepted) {
          if (response.id && response.id !== target) throw Error('Unexpected steering target')
          if (terminal === 'completed' && (hasCall || (Array.isArray(response.output) &&
              response.output.some(item => record(item).type === 'function_call')))) {
            state.pending = { responseId: target, steerId: accepted, messageId: submitted.id, digest: fingerprint(submitted.text) }
          } else if (terminal === 'completed' || (terminal === 'incomplete' && record(response.incomplete_details).reason === 'steered')) {
            waiting = event
            return []
          }
        } else if (submitted) state.retire = true
      }
      return [event]
    },
  }
  return state
}
