import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostContext } from './context.ts'
import type { Route } from './providers.ts'
import { configuredTransport } from './config.ts'
import { closeIdleSockets, type SocketPool } from '../features/transport.ts'
import { isFastMode, isProviderState, isRecord, isTransport, record, type ProviderState } from '../shared/contracts.ts'
import { createTransportStatus } from './status.ts'

function readState(path: string) {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return record(parsed)
  } catch {
    return {}
  }
}

function writeState(dir: string, providers: Map<string, ProviderState>) {
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, 'state.' + process.pid + '.tmp')
  try {
    writeFileSync(temp, JSON.stringify({ providers: [...providers.values()] }, null, 2) + '\n', { mode: 0o600 })
    renameSync(temp, join(dir, 'state.json'))
  } finally {
    rmSync(temp, { force: true })
  }
}

function readBody(req: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 4096) reject(new Error('body too large'))
      else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

export function registerStateRoute(ctx: HostContext, config: unknown, eligibleRoutes: () => Route[], socketPool?: SocketPool) {
  const dir = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'codex-ws')
  const stored = readState(join(dir, 'state.json'))
  const rows = Array.isArray(stored.providers) ? stored.providers.map(value => ({
    enabled: false, remoteCompact: false, ...record(value),
  })).filter(isProviderState) : []
  let saved = new Map<string, ProviderState>()
  for (const { provider, enabled, transport, fast, remoteCompact } of rows) {
    saved.set(provider, { provider, enabled, transport, fast, remoteCompact })
  }
  const status = createTransportStatus()

  // Snapshot legacy global choices only for the Responses routes present at upgrade.
  // A provider configured later always starts with acceleration disabled.
  let legacy = !Array.isArray(stored.providers) && (isTransport(stored.transport) || typeof stored.fast === 'boolean')
  function routes() {
    const routes = eligibleRoutes()
    if (legacy && routes.length) {
      legacy = false
      for (const { provider } of routes) saved.set(provider, {
        provider, enabled: false, transport: isTransport(stored.transport) ? stored.transport : configuredTransport(config),
        fast: stored.fast === true ? 'fast' : 'disabled', remoteCompact: false,
      })
      try { writeState(dir, saved) } catch { /* Retain the old file and retry persistence on the next edit. */ }
    }
    return routes
  }

  function preferences(provider: string): ProviderState {
    return saved.get(provider) ?? { provider, enabled: false, transport: configuredTransport(config), fast: 'disabled', remoteCompact: false }
  }
  const publicState = (available: Route[]) => ({ providers: available.map(({ provider }) => preferences(provider)) })

  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: '/codex-ws/state',
      handler: async (req, res) => {
        const rejection = ctx.connection?.requestRejection?.(req)
        if (rejection !== undefined) {
          res.statusCode = rejection
          res.end()
          return
        }
        if (req.method === 'GET') {
          const state = publicState(routes())
          if (req.headers?.accept === 'text/event-stream') {
            status.watch(req, res, state.providers)
          } else sendJson(res, 200, state)
          return
        }
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.setHeader('allow', 'GET, POST')
          res.end()
          return
        }
        let body: unknown
        try { body = JSON.parse(await readBody(req)) } catch { /* invalid request */ }
        if (!isRecord(body) || typeof body.provider !== 'string' ||
            !('enabled' in body || 'transport' in body || 'fast' in body || 'remoteCompact' in body) ||
            ('enabled' in body && typeof body.enabled !== 'boolean') ||
            ('remoteCompact' in body && typeof body.remoteCompact !== 'boolean') ||
            ('transport' in body && !isTransport(body.transport)) ||
            ('fast' in body && !isFastMode(body.fast)) ||
            Object.keys(body).some(key => !['provider', 'enabled', 'transport', 'fast', 'remoteCompact'].includes(key))) {
          sendJson(res, 400, { error: 'Expected a provider and valid Codex preferences' })
          return
        }
        // Re-check the live protocol after reading the body, before applying any partial update.
        const available = routes()
        const { provider } = body
        if (!available.some(route => route.provider === provider)) {
          sendJson(res, 404, { error: 'Responses provider unavailable' })
          return
        }
        // Preferences can be saved before the first Agent mounts a compression service.
        const previous = preferences(provider)
        const next = { ...previous }
        if (typeof body.enabled === 'boolean') next.enabled = body.enabled
        if (isTransport(body.transport)) next.transport = body.transport
        if (isFastMode(body.fast)) next.fast = body.fast
        if (typeof body.remoteCompact === 'boolean') next.remoteCompact = body.remoteCompact
        const updated = new Map(saved).set(provider, next)
        try { writeState(dir, updated) } catch {
          sendJson(res, 500, { error: 'Could not save provider settings' })
          return
        }
        saved = updated
        if (previous.enabled !== next.enabled || previous.transport !== next.transport) {
          status.reset(provider, next.enabled && next.transport !== 'auto' ? next.transport : undefined)
          closeIdleSockets(provider, socketPool)
        }
        sendJson(res, 200, publicState(available))
      },
    })
    return () => { status.dispose(); unregister() }
  }, 'codex-ws: /codex-ws/state')

  return { routes, preferences, observe: status.observe, compacting: status.compacting }
}
