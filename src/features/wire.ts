import { isRecord, record, type Fields } from '../shared/contracts.ts'

export interface CreateBody extends Fields {
  input: Fields[]
  previous_response_id?: string
}

export interface ResponseEvent extends Fields {
  type: string
}

// Gateways read these routing fields before potentially multi-megabyte input.
export function serializeRequest(body: CreateBody, websocket: boolean) {
  const { model, service_tier, previous_response_id, input, stream, type, ...rest } = body
  return JSON.stringify({
    ...(websocket ? { type: 'response.create' } : {}),
    model, stream: true, service_tier,
    ...(websocket ? { previous_response_id } : {}),
    input, ...rest,
  })
}

export function parseEvent(text: string): ResponseEvent {
  const data: unknown = JSON.parse(text)
  if (!isRecord(data) || typeof data.type !== 'string' || !data.type) throw Error('missing Responses event type')
  return { ...data, type: data.type }
}

/** Some compatible providers use response.done with the status on the nested response. */
export function terminalType(event: Fields) {
  switch (event.type) {
    case 'response.completed':
    case 'response.done': {
      const response = record(event.response)
      if (response.error) return 'failed'
      switch (response.status) {
        case 'incomplete': return 'incomplete'
        case 'cancelled':
        case 'canceled': return 'cancelled'
        case undefined:
        case 'completed': return 'completed'
        default: return 'failed'
      }
    }
    case 'response.incomplete': return 'incomplete'
    case 'response.cancelled':
    case 'response.canceled': return 'cancelled'
    case 'response.failed':
    case 'error': return 'failed'
  }
}

export function eventError(event: Fields) {
  return record(event.type === 'error' ? event.error ?? event : record(event.response).error)
}

/** Relays put usage on the event, the response, or the error envelope. */
export function eventUsage(event: Fields) {
  const response = record(event.response)
  return response.usage ?? event.usage ?? record(event.error).usage ?? record(response.error).usage
}

function hasPayload(value: Fields) {
  const output = value.output
  return value.usage != null || value.delta != null || value.item != null || value.part != null ||
    value.output_text != null || value.output_index != null ||
    (output != null && (!Array.isArray(output) || output.length > 0))
}

export const isRateLimit = (type: string) => type === 'codex.rate_limits' || type === 'rate_limits.updated'
export const isResponseMetadata = (type: string) => type === 'response.metadata' || type === 'codex.response.metadata'
export const isLifecycle = (type: string) => type === 'response.created' || type === 'response.in_progress' || type === 'response.queued'

// Only known control frames may precede a safe rejection. Treat unfamiliar stream
// events, nonempty snapshots and usage (even without visible text) as work.
export function hasResponseWork(event: ResponseEvent) {
  const response = record(event.response)
  if (hasPayload(event) || hasPayload(response) || hasPayload(record(event.error)) || hasPayload(record(response.error))) return true
  if (event.type === 'responsesapi.websocket_timing' || event.safety_buffering != null) return false
  if (isResponseMetadata(event.type)) {
    if (['safety_buffering', 'safety_buffering_released'].includes(String(record(event.metadata).type))) return false
    return !isRecord(event.headers) || Object.keys(event).some(key => !['type', 'headers', 'sequence_number', 'response_id', 'stream_id'].includes(key))
  }
  return !isRateLimit(event.type) && !isLifecycle(event.type) && !terminalType(event)
}

export function failureStatus(event: Fields) {
  const error = eventError(event)
  const raw = Number(event.status ?? event.status_code ?? error.status ?? error.status_code)
  return Number.isInteger(raw) && raw >= 400 && raw < 600 ? raw : undefined
}

export function nonempty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}
