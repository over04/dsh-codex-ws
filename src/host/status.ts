import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ActiveTransport, ProviderState } from '../shared/contracts.ts'

const keyOf = (sessionId: string, provider: string, model: string) => JSON.stringify([sessionId, provider, model])

/** Only the observed transport is retained. No session history is read or changed. */
export function createTransportStatus() {
  const recent = new Map<string, { provider: string; transport: ActiveTransport }>()
  const viewers = new Map<ServerResponse, { key: string; provider: string }>()
  function publish(key: string, transport: ActiveTransport) {
    for (const [res, target] of viewers) {
      if (target.key === key && !res.writableNeedDrain) res.write('data: ' + transport + '\n\n')
    }
  }

  function watch(req: IncomingMessage, res: ServerResponse, providers: ProviderState[]) {
    const query = new URLSearchParams(req.url?.split('?')[1])
    const sessionId = query.get('sessionId')
    const provider = query.get('provider')
    const model = query.get('model')
    if (!sessionId || !provider || !model || !providers.some(row => row.provider === provider && row.transport === 'auto')) {
      res.statusCode = 204
      res.end()
      return
    }
    const key = keyOf(sessionId, provider, model)
    res.setHeader('content-type', 'text/event-stream')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-accel-buffering', 'no')
    res.write('data: ' + (recent.get(key)?.transport ?? 'websocket') + '\n\n')
    viewers.set(res, { key, provider })
    res.once('close', () => viewers.delete(res))
  }

  function observe({ sessionId, provider, model, purpose }: {
    sessionId?: string; provider: string; model: string; purpose?: string
  }) {
    // Background tasks such as compaction must not replace the conversation's status.
    if (!sessionId || purpose) return
    const key = keyOf(sessionId, provider, model)
    const current = { provider, transport: recent.get(key)?.transport ?? 'websocket' }
    recent.delete(key)
    recent.set(key, current)
    if (recent.size > 256) recent.delete(recent.keys().next().value ?? '')
    return (transport: ActiveTransport) => {
      if (recent.get(key) !== current || current.transport === transport) return
      current.transport = transport
      publish(key, transport)
    }
  }

  function reset(provider: string, mode: ActiveTransport) {
    for (const [key, value] of recent) {
      if (value.provider === provider) recent.delete(key)
    }
    // A different browser may have changed this provider from auto to a fixed transport.
    for (const [res, target] of viewers) {
      if (target.provider === provider) res.end('data: ' + mode + '\n\n')
    }
  }

  return {
    observe, reset, watch,
    dispose() {
      for (const res of viewers.keys()) res.end()
      viewers.clear()
      recent.clear()
    },
  }
}
