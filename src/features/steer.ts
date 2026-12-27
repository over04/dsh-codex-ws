import { record, type Fields } from '../shared/contracts.ts'
import { fingerprint } from './continuation.ts'
import { eventUsage, hasResponseWork, nonempty, terminalType, type CreateBody, type ResponseEvent } from './wire.ts'

export interface Submission { id: string; text: string; commit(): boolean | void }
export interface SteeringNotice { kind: 'sent' | 'delivered' | 'fallback'; messageId: string }
export interface Steering {
  listen(offer: (input: Submission) => void): () => void
  contains(id: string, text: string): boolean
  notice?(state: SteeringNotice): void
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
export function followUpBoundary(event: ResponseEvent): ResponseEvent {
  const boundary = { ...event, type: 'codex-ws/follow-up' }
  boundaries.add(boundary)
  return boundary
}
const fallbacks = new WeakMap<object, 'completed' | 'steered'>()
export const steerFallback = (event: Fields) => fallbacks.get(event)
const failedHandoffs = new WeakMap<object, ResponseEvent>()
export const failedSteerPredecessor = (event: Fields) => failedHandoffs.get(event)

/** One in-flight submission per response. A second arrival waits in the native inbox. */
export function steeringExchange(source: Steering, send: (frame: string) => boolean) {
  let detach: (() => void) | undefined
  let submitted: Submission | undefined, accepted: string | undefined, target: string | undefined
  let waiting: ResponseEvent | undefined, hasCall = false, hasUnsafeCall = false, attempted = false
  const close = () => { detach?.(); detach = undefined }
  const notice = (kind: SteeringNotice['kind'], { id }: Submission) => {
    try { source.notice?.({ kind, messageId: id }) } catch { /* A UI notice cannot change delivery. */ }
  }
  const abandon = () => {
    if (submitted) notice('fallback', submitted)
    submitted = undefined; accepted = undefined
  }
  const queuedFallback = () => {
    if (!waiting || !submitted || !accepted || hasUnsafeCall) return
    const saved = waiting, response = record(saved.response)
    // Only this socket could start the queued successor. Keep the host input
    // pending and settle the proven predecessor without changing its wire status.
    if (response.id !== target || response.error != null || (response.output !== undefined && !Array.isArray(response.output))) return
    const terminal = terminalType(saved)
    if (terminal !== 'completed' && terminal !== 'incomplete') return
    if (response.status != null && response.status !== terminal) return
    fallbacks.set(saved, terminal === 'completed' ? 'completed' : 'steered')
    abandon()
    waiting = undefined
    return saved
  }
  const state = {
    close, abandon, queuedFallback, pending: undefined as QueuedSteer | undefined, retire: false,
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
          if (submitted.commit() === false) {
            // The host removed or edited the input after it was sent. None of
            // this successor's frames may be published on the host stream.
            state.retire = true
            const predecessor = queuedFallback()
            return predecessor ? [predecessor] : []
          }
          const boundary = { ...waiting, type: 'codex-ws/steered' }
          boundaries.add(boundary)
          frames.push(boundary)
          notice('delivered', submitted)
          waiting = undefined; accepted = undefined; submitted = undefined; target = undefined
          hasCall = hasUnsafeCall = attempted = false
        }
        if (id && !target) {
          target = id
          detach = source.listen(input => {
            if (attempted) return
            attempted = true
            const frame = JSON.stringify({ type: 'response.steer', previous_response_id: id, input: input.text })
            if (send(frame)) { submitted = input; notice('sent', input) }
            else notice('fallback', input)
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
        const fallback = queuedFallback()
        if (fallback) return [fallback]
        abandon()
        if (!waiting) return []
        const saved = waiting
        waiting = undefined
        return [saved]
      }
      if (event.type === 'response.steer.pending') return []
      const terminal = terminalType(event)
      // No successor output may be accepted before its response.created. A
      // provider error is still a provider error, not a lost-connection fallback.
      if (waiting && (terminal === 'completed' || terminal === 'incomplete' || !terminal && hasResponseWork(event))) {
        throw Error('Unexpected event before steering successor')
      }
      if (waiting && terminal) failedHandoffs.set(event, waiting)
      const itemKind = record(event.item).type
      if (itemKind === 'function_call' || event.type.startsWith('response.function_call_arguments.')) hasCall = true
      hasUnsafeCall ||= hasCall || itemKind === 'custom_tool_call' || event.type.startsWith('response.custom_tool_call_input.') ||
        (Array.isArray(response.output) && response.output.some(item => ['function_call', 'custom_tool_call'].includes(String(record(item).type))))
      if (terminal) {
        close()
        if (submitted && target && accepted) {
          if (response.id && response.id !== target) throw Error('Unexpected steering target')
          if (terminal === 'completed' && (hasCall || (Array.isArray(response.output) &&
              response.output.some(item => record(item).type === 'function_call')))) {
            state.pending = { responseId: target, steerId: accepted, messageId: submitted.id, digest: fingerprint(submitted.text) }
            abandon()
          } else if (terminal === 'completed' || (terminal === 'incomplete' && record(response.incomplete_details).reason === 'steered')) {
            waiting = event
            return []
          } else abandon()
        } else if (submitted) { state.retire = true; abandon() }
      }
      return [event]
    },
  }
  return state
}
