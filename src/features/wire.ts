import { isRecord, record, type Fields } from '../shared/contracts.ts'

export interface CreateBody extends Fields {
  input: Fields[]
  previous_response_id?: string
}

export interface ResponseEvent extends Fields {
  type: string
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

export function nonempty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}
