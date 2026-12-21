import { isRecord, type Fields } from '../shared/contracts.ts'

export interface CreateBody extends Fields {
  input: Fields[]
  previous_response_id?: string
}

export interface ResponseEvent extends Fields {
  type: string
}

export function parseEvent(text: string): ResponseEvent {
  const data: unknown = JSON.parse(text)
  if (!isRecord(data) || typeof data.type !== 'string') throw Error('missing Responses event type')
  return { ...data, type: data.type }
}
