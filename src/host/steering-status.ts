import type { IncomingMessage, ServerResponse } from 'node:http'
import { validId } from '../shared/contracts.ts'

export interface SteeringItem {
  messageId: string
  requestId?: string
  kind: 'realtime' | 'fallback'
}

type Reading = { owner: object; provider: string; active: boolean; items: Map<string, SteeringItem> }

/** One ephemeral, content-free reading per conversation, shared over the existing authenticated state route. */
export function createSteeringStatus() {
  const readings = new Map<string, Reading>()
  const viewers = new Map<ServerResponse, string>()
  const write = (res: ServerResponse, data: string) => {
    if (res.writableEnded || res.destroyed) { viewers.delete(res); return }
    try { res.write(data) } catch { viewers.delete(res) }
  }
  const publish = (sessionId: string, res?: ServerResponse) => {
    const reading = readings.get(sessionId)
    const data = 'data: ' + JSON.stringify({ active: reading?.active ?? false, items: [...reading?.items.values() ?? []] }) + '\n\n'
    if (res) write(res, data)
    else for (const [viewer, id] of viewers) if (id === sessionId && !viewer.writableNeedDrain) write(viewer, data)
  }
  const reset = (sessionId: string) => {
    if (readings.delete(sessionId)) publish(sessionId)
  }
  return {
    watch(req: IncomingMessage, res: ServerResponse) {
      const sessionId = new URLSearchParams(req.url?.split('?')[1]).get('sessionId')
      if (!validId(sessionId)) { res.statusCode = 400; res.end(); return }
      res.setHeader('content-type', 'text/event-stream')
      res.setHeader('cache-control', 'no-store')
      res.setHeader('x-accel-buffering', 'no')
      viewers.set(res, sessionId)
      res.once('close', () => viewers.delete(res))
      res.on('drain', () => publish(sessionId, res))
      publish(sessionId, res)
    },
    begin(sessionId: string, provider: string, owner: object, active: boolean) {
      const previous = readings.get(sessionId)
      readings.delete(sessionId)
      readings.set(sessionId, { owner, provider, active, items: previous?.items ?? new Map() })
      if (readings.size > 256) {
        const oldest = [...readings].find(([id, value]) => id !== sessionId && !value.active)?.[0]
        if (oldest) reset(oldest)
      }
      publish(sessionId)
    },
    ready(sessionId: string, owner: object, active: boolean) {
      const reading = readings.get(sessionId)
      if (!reading || reading.owner !== owner || reading.active === active) return
      reading.active = active
      publish(sessionId)
    },
    item(sessionId: string, item: SteeringItem, owner?: object) {
      const reading = readings.get(sessionId)
      if (!reading || (owner && reading.owner !== owner)) return
      const previous = reading.items.get(item.messageId)
      if (previous?.kind === item.kind && previous.requestId === item.requestId) return
      reading.items.delete(item.messageId)
      reading.items.set(item.messageId, item)
      // Keep recent settled IDs long enough for the browser's native projection to catch up.
      if (reading.items.size > 64) reading.items.delete(reading.items.keys().next().value ?? '')
      publish(sessionId)
    },
    get(sessionId: string, messageId: string) { return readings.get(sessionId)?.items.get(messageId) },
    reset,
    invalidate(provider: string) {
      for (const [id, reading] of readings) if (reading.provider === provider) reset(id)
    },
    dispose() {
      for (const res of viewers.keys()) res.end()
      viewers.clear()
      readings.clear()
    },
  }
}
