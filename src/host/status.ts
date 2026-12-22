import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ActiveTransport, ProviderState } from '../shared/contracts.ts'

const keyOf = (sessionId: string, provider: string, model: string) => JSON.stringify([sessionId, provider, model])

/** Ephemeral transport and remote progress signals, never model content. */
export function createTransportStatus() {
  const recent = new Map<string, { provider: string; transport: ActiveTransport }>()
  const viewers = new Map<ServerResponse, { key: string; provider: string }>()
  const remote = new Set<string>()
  const progress = new Map<ServerResponse, string>()

  function compacting(sessionId: string, id: string) {
    const key = JSON.stringify([sessionId, id])
    const publish = (active: boolean) => {
      if (active) remote.add(key)
      else remote.delete(key)
      for (const [res, target] of progress) {
        if (target === key) res.write('data: ' + active + '\n\n')
      }
    }
    publish(true)
    return () => publish(false)
  }

  function publish(key: string, transport: ActiveTransport) {
    for (const [res, target] of viewers) {
      if (target.key === key && !res.writableNeedDrain) res.write('data: ' + transport + '\n\n')
    }
  }

  function openStream(res: ServerResponse, value: string | boolean) {
    res.setHeader('content-type', 'text/event-stream')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-accel-buffering', 'no')
    res.write('data: ' + value + '\n\n')
  }

  function watch(req: IncomingMessage, res: ServerResponse, providers: ProviderState[]) {
    const query = new URLSearchParams(req.url?.split('?')[1])
    const sessionId = query.get('sessionId')
    const compaction = query.get('compaction')
    if (sessionId && compaction && providers.some(row => row.enabled && row.remoteCompact)) {
      const key = JSON.stringify([sessionId, compaction])
      openStream(res, remote.has(key))
      progress.set(res, key)
      res.once('close', () => progress.delete(res))
      return
    }
    const provider = query.get('provider')
    const model = query.get('model')
    if (!sessionId || !provider || !model || !providers.some(row => row.enabled && row.provider === provider && row.transport === 'auto')) {
      res.statusCode = 204
      res.end()
      return
    }
    const key = keyOf(sessionId, provider, model)
    openStream(res, recent.get(key)?.transport ?? 'websocket')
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

  function reset(provider: string, mode?: ActiveTransport) {
    for (const [key, value] of recent) {
      if (value.provider === provider) recent.delete(key)
    }
    // A different browser may have changed this provider from auto to a fixed transport.
    for (const [res, target] of viewers) {
      if (target.provider === provider) res.end(mode ? 'data: ' + mode + '\n\n' : undefined)
    }
  }

  return {
    observe, reset, watch, compacting,
    dispose() {
      for (const res of progress.keys()) res.end()
      progress.clear()
      remote.clear()
      for (const res of viewers.keys()) res.end()
      viewers.clear()
      recent.clear()
    },
  }
}
