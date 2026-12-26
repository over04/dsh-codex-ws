import type { HostContext, PresetAgent } from './context.ts'
import { closeSession, type SocketPool } from '../features/transport.ts'

// A saved thread can be unloaded and opened again with the same id. Keep its
// cache identity, but never inherit a disposed model client's fallback or socket.
export function bindClients(ctx: HostContext, pool: SocketPool, lifetime: AbortSignal, reset: (id: string) => void,
  startup?: (agent: PresetAgent, signal: AbortSignal) => Promise<void>) {
  const clients = new Map<string, { agent: PresetAgent; controller: AbortController }>()
  const fresh = new Set<string>()
  function release(id: string) {
    fresh.delete(id)
    clients.get(id)?.controller.abort()
    clients.delete(id)
    closeSession(pool, id)
    reset(id)
  }
  function bind(agent: PresetAgent) {
    const id = agent.session?.id
    if (!id || clients.get(id)?.agent === agent) return
    if (clients.has(id) || (pool.owners.has(id) && pool.owners.get(id)?.deref() !== agent)) release(id)
    clients.set(id, { agent, controller: new AbortController() })
    pool.owners.set(id, new WeakRef(agent))
  }
  function scheduleStartup(agent: PresetAgent, client: { controller: AbortController }, signal?: AbortSignal) {
    if (!startup) return
    const active = AbortSignal.any([lifetime, client.controller.signal, ...(signal ? [signal] : [])])
    // Never block agent creation. Give already queued input priority over speculation.
    const start = setImmediate(() => {
      active.removeEventListener('abort', cancel)
      if (!active.aborted) {
        void startup(agent, active).catch(error => {
          if (!active.aborted) ctx.logger?.debug?.('codex-ws: startup prewarm skipped:', error instanceof Error ? error.message : String(error))
        })
      }
    })
    const cancel = () => clearImmediate(start)
    active.addEventListener('abort', cancel, { once: true })
  }
  ctx.on('agent/created', ({ agent, source, signal }) => {
    bind(agent)
    const id = agent.session?.id
    const client = id ? clients.get(id) : undefined
    if (!startup || !id || !client || (source !== 'startup' && source !== 'clear')) return
    fresh.add(id)
    scheduleStartup(agent, client, signal)
  })
  ctx.on('session/event', (session, event) => {
    const id = session.id
    if (!id || !fresh.has(id)) return
    if (event.type === 'request/header' || event.type === 'turn/start') {
      fresh.delete(id)
      return
    }
    if (event.type === 'model/selection' && !session.requestHeader?.()) {
      const client = clients.get(id)
      if (client && client.agent.session === session) scheduleStartup(client.agent, client)
    }
  })
  ctx.on('agent/disposed', ({ agent }) => {
    const id = agent.session?.id
    if (id && clients.get(id)?.agent === agent) release(id)
  })
  const registry = ctx.get?.('agents')
  if (registry) {
    for (const agent of registry.list()) bind(agent)
    // An Agent may have closed while the previous mount was awaiting handoff.
    for (const id of pool.owners.keys()) if (!clients.has(id)) release(id)
  }
  return (id?: string, abort?: AbortSignal) => {
    const agents = id ? ctx.get?.('agents') : undefined
    const agent = id ? agents?.get(id) : undefined
    if (agent) bind(agent)
    const client = id ? clients.get(id) : undefined
    const session = client?.agent.session
    const seq = session && agents?.turnBoundaryOf?.(session).openTurnStartSeq
    const signals = [lifetime]
    if (client) signals.push(client.controller.signal)
    if (abort) signals.push(abort)
    return { signal: AbortSignal.any(signals), turnKey: seq == null ? undefined : `${id}:${seq}` }
  }
}
