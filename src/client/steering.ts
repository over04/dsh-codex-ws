import { record, validId } from '../shared/contracts.ts'
import { decorate } from '../shared/decorate.ts'
import { STATE_ROUTE, type WebContext } from './adapter.ts'

export const STEERING_BRIDGE = Symbol.for('dsh.codex-ws.steering.v1')
export const STEERING_BRIDGE_EVENT = 'dsh-codex-ws:steering-bridge-v1'
type Item = Readonly<{ messageId?: string; requestId?: string; kind: 'realtime' | 'fallback' }>
type Snapshot = Readonly<{ active: boolean; items: readonly Item[] }>
type Room = {
  listeners: Set<() => void>
  stream?: EventSource
  host?: Snapshot
  snapshot?: Snapshot
  optimistic: Set<string>
}

/** Presentation only. A native request ID is registered before its receipt or queue echo can render. */
export function createSteeringBridge(open: (url: string) => EventSource = url => new EventSource(url)) {
  const rooms = new Map<string, Room>()
  let disposed = false
  function publish(room: Room) {
    const pending = [...room.optimistic].map(requestId => Object.freeze({ requestId, kind: 'realtime' as const }))
    const snapshot = room.host && Object.freeze({ active: room.host.active,
      items: Object.freeze([...room.host.items, ...pending]) })
    if (JSON.stringify(room.snapshot) === JSON.stringify(snapshot)) return
    room.snapshot = snapshot
    for (const notify of room.listeners) {
      try { notify() } catch { /* A presentation subscriber does not own the native admission. */ }
    }
  }
  function watch(sessionId: string, room: Room) {
    try {
      const stream = open(STATE_ROUTE + '?' + new URLSearchParams({ steering: '1', sessionId }))
      room.stream = stream
      stream.onmessage = ({ data }) => {
        if (room.stream !== stream) return
        try {
          const { active, items } = record(JSON.parse(data))
          if (typeof active !== 'boolean' || !Array.isArray(items)) return
          const safe = items.flatMap(value => {
            const { messageId, requestId, kind } = record(value)
            return validId(messageId) && (kind === 'realtime' || kind === 'fallback')
              ? [Object.freeze({ messageId, ...(validId(requestId) ? { requestId } : {}), kind })] : []
          })
          for (const item of safe) if (item.requestId) room.optimistic.delete(item.requestId)
          if (!active) room.optimistic.clear()
          room.host = { active, items: safe }
          publish(room)
        } catch { /* A malformed reading cannot replace a known native state. */ }
      }
      stream.onerror = () => {
        if (room.stream !== stream) return
        room.host = undefined
        room.optimistic.clear()
        publish(room)
      }
    } catch { /* No compatible host or EventSource: leave native presentation unchanged. */ }
  }
  function release(sessionId: string, room: Room) {
    const stream = room.stream
    room.stream = undefined
    stream?.close()
    rooms.delete(sessionId)
    room.host = undefined
    room.optimistic.clear()
    publish(room)
  }
  const bridge = Object.freeze({
    getSnapshot: (sessionId: string) => rooms.get(sessionId)?.snapshot,
    subscribe(sessionId: string, listener: () => void) {
      if (disposed || !validId(sessionId)) return () => {}
      let room = rooms.get(sessionId)
      if (!room) {
        room = { listeners: new Set(), optimistic: new Set() }
        rooms.set(sessionId, room)
      }
      const current = room
      current.listeners.add(listener)
      if (!current.stream) watch(sessionId, current)
      return () => {
        current.listeners.delete(listener)
        if (!current.listeners.size && rooms.get(sessionId) === current) release(sessionId, current)
      }
    },
  })
  return {
    bridge,
    start(sessionId: string, requestId: string) {
      const room = rooms.get(sessionId)
      if (!room?.host?.active || !validId(requestId) || room.optimistic.size >= 16) return
      room.optimistic.add(requestId)
      publish(room)
      return () => { if (room.optimistic.delete(requestId)) publish(room) }
    },
    dispose() {
      disposed = true
      for (const [sessionId, room] of rooms) release(sessionId, room)
    },
  }
}

type Session = { sessionId: string; beginSubmission?(...args: unknown[]): { requestId?: string } }
interface Sink {
  sendSession(session: Session, text: string, attachments: readonly string[], mode: string,
    signal?: AbortSignal, accept?: () => void): Promise<unknown>
}

export function bindSteeringSubmit(controller: Sink | undefined, state: ReturnType<typeof createSteeringBridge>) {
  const send = controller?.sendSession
  if (!controller || typeof send !== 'function') return
  return decorate(controller, 'sendSession', async function (this: Sink, ...args) {
      const [session, text, attachments, mode, signal, accept] = args
      if (mode !== 'steer' || !text.trim() || attachments.length || signal?.aborted ||
          typeof session.beginSubmission !== 'function' || !state.bridge.getSnapshot(session.sessionId)?.active) {
        return send.apply(this, args)
      }
      let abandon: (() => void) | undefined
      const wrapped = new Proxy(session, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target)
          if (typeof value !== 'function') return value
          if (key !== 'beginSubmission') return value.bind(target)
          return (...params: unknown[]) => {
            const input: unknown = value.apply(target, params)
            const { requestId } = record(input)
            if (validId(requestId)) abandon = state.start(session.sessionId, requestId)
            return input
          }
        },
      })
      try {
        const outcome = await send.call(this, wrapped, text, attachments, mode, signal, accept)
        if (record(outcome).kind !== 'success') abandon?.()
        return outcome
      } catch (error) {
        abandon?.()
        throw error
      }
  })
}

export function registerSteeringBridge(ctx: WebContext) {
  ctx.effect(() => {
    const state = createSteeringBridge()
    Reflect.set(window, STEERING_BRIDGE, state.bridge)
    const changed = () => window.dispatchEvent?.(new Event(STEERING_BRIDGE_EVENT))
    const restore = bindSteeringSubmit(ctx.get?.('conversation') as Sink | undefined, state)
    changed()
    return () => {
      restore?.()
      if (Reflect.get(window, STEERING_BRIDGE) === state.bridge) {
        Reflect.deleteProperty(window, STEERING_BRIDGE)
        changed()
      }
      state.dispose()
    }
  }, 'codex-ws: publish session steering state')
}
