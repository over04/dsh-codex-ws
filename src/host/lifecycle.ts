import type { HostContext, PresetAgent } from './context.ts'
import { closeSession, type SocketPool } from '../features/transport.ts'

// A saved thread can be unloaded and opened again with the same id. Keep its
// cache identity, but never inherit a disposed model client's fallback or socket.
export function bindClients(ctx: HostContext, pool: SocketPool, lifetime: AbortSignal, reset: (id: string) => void,
  startup?: (agent: PresetAgent, signal: AbortSignal) => Promise<void>) {
  const clients = new Map<string, { agent: PresetAgent; controller: AbortController }>()
  function release(id: string) {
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
  ctx.on('agent/created', ({ agent, source, signal }) => {
    bind(agent)
    const client = agent.session?.id && clients.get(agent.session.id)
    if (!startup || !client || (source !== 'startup' && source !== 'clear')) return
    const active = AbortSignal.any([lifetime, client.controller.signal, ...(signal ? [signal] : [])])
    // Never block agent creation. Give already queued input priority over speculation.
    const start = setImmediate(() => {
      active.removeEventListener('abort', cancel)
      if (!active.aborted) void startup(agent, active).catch(() => {})
    })
    const cancel = () => clearImmediate(start)
    active.addEventListener('abort', cancel, { once: true })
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
