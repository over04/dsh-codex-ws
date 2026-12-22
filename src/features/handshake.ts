import { channel } from 'node:diagnostics_channel'
import { record, type Fields } from '../shared/contracts.ts'

const created = channel('undici:request:create')
const received = channel('undici:request:headers')
const failed = channel('undici:request:error')
const opened = channel('undici:websocket:open')
const sizeHeader = 'x-codex-websocket-max-message-bytes'
const allowed = new Set(['retry-after', 'retry-after-ms', 'x-request-id', 'request-id'])

// WebSocket ErrorEvent.message is often empty. Only follow the exact Undici request
// synchronously created by this constructor, never other traffic in the shared host.
export function handshake() {
  let request: object | undefined
  let socket: unknown
  const facts: { status?: number; headers?: Fields; networkCode?: string; maxMessageBytes?: number } = {}
  function size(value: unknown) {
    const raw = String(value)
    if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) facts.maxMessageBytes = Number(raw)
  }
  function upgraded(message: unknown) {
    const data = record(message)
    if (socket && socket === data.websocket) size(record(record(data.handshakeResponse).headers)[sizeHeader])
  }
  function bind(message: unknown) {
    const candidate = record(message).request
    if (!request && candidate && typeof candidate === 'object' && record(candidate).upgrade === 'websocket') request = candidate
  }
  function headers(message: unknown) {
    const data = record(message)
    if (!request || request !== data.request) return
    const response = record(data.response)
    if (typeof response.statusCode !== 'number') return
    if (response.statusCode !== 101) facts.status = response.statusCode
    const pairs = response.headers
    if (!Array.isArray(pairs)) return
    const picked: Fields = {}
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const name = String(pairs[i]).toLowerCase()
      if (response.statusCode === 101 && name === sizeHeader) size(pairs[i + 1])
      if (allowed.has(name)) picked[name] = String(pairs[i + 1]).slice(0, 256)
    }
    facts.headers = picked
  }
  function failure(message: unknown) {
    const data = record(message)
    if (request && request === data.request) facts.networkCode = networkCode(data.error)
  }
  return {
    facts,
    open<T>(construct: () => T) {
      created.subscribe(bind)
      received.subscribe(headers)
      failed.subscribe(failure)
      opened.subscribe(upgraded)
      try {
        const result = construct()
        socket = result
        return result
      } finally { created.unsubscribe(bind) }
    },
    dispose() {
      received.unsubscribe(headers)
      failed.unsubscribe(failure)
      opened.unsubscribe(upgraded)
      socket = request = undefined
    },
  }
}

export function networkCode(error: unknown) {
  for (let i = 0; i < 4 && error; i++) {
    const { code, cause } = record(error)
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) return code
    error = cause
  }
}
