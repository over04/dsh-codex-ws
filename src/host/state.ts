import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostContext } from './context.ts'
import type { Route } from './providers.ts'
import { configuredTransport } from './config.ts'
import { closeIdleSockets, type SocketPool } from '../features/transport.ts'
import { allowsPersistent, isAsyncCompactPercent, isCacheTtl, isFastMode, isModelPreset, isPostTurnPercent, isProviderState, isRecord, isTransport, record, validId, type ProviderState } from '../shared/contracts.ts'
import { createTransportStatus } from './status.ts'
import { createSteeringStatus } from './steering-status.ts'

// A draft may not yet belong to the saved catalog. Inherited catalogs have no explicit list.
function savedModel(route: Route, model: string) {
  const { models } = route.profile
  return !Array.isArray(models) || models.some(entry => record(entry).id === model)
}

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
  const rows = Array.isArray(stored.providers) ? stored.providers.map<unknown>(value => ({
    enabled: false, remoteCompact: false, responsesLite: 'auto', ...record(value),
  })).filter(isProviderState) : []
  let saved = new Map<string, ProviderState>()
  type ChangeListener = (provider: string, previous: ProviderState, next: ProviderState) => void
  const changes = new Set<ChangeListener>()
  function onChange(listener: ChangeListener) {
    changes.add(listener)
    return () => changes.delete(listener)
  }
  for (const { provider, enabled, transport, fast, cacheTtl, remoteCompact, responsesLite, asyncCompact, asyncCompactPercent, steering,
    postTurnCompactPercent, persistentModels, videoModels, modelPresets } of rows) {
    saved.set(provider, { provider, enabled, transport, fast, remoteCompact, responsesLite,
      ...(asyncCompact ? { asyncCompact } : {}),
      ...(asyncCompactPercent && asyncCompactPercent !== 65 ? { asyncCompactPercent } : {}),
      ...(steering ? { steering } : {}),
      ...(postTurnCompactPercent ? { postTurnCompactPercent } : {}),
      ...(cacheTtl && cacheTtl !== 'default' ? { cacheTtl } : {}),
      ...(modelPresets ? { modelPresets } : {}),
      ...(videoModels ? { videoModels } : {}),
      ...(persistentModels?.length ? { persistentModels: [...new Set(persistentModels)] } : {}) })
  }
  const status = createTransportStatus()
  const steering = createSteeringStatus()

  // Snapshot legacy global choices only for the Responses routes present at upgrade.
  // A provider configured later always starts with acceleration disabled.
  let legacy = !Array.isArray(stored.providers) && (isTransport(stored.transport) || typeof stored.fast === 'boolean')
  function routes() {
    const routes = eligibleRoutes()
    if (legacy && routes.length) {
      legacy = false
      for (const { provider } of routes) saved.set(provider, {
        provider, enabled: false, transport: isTransport(stored.transport) ? stored.transport : configuredTransport(config),
        fast: stored.fast === true ? 'fast' : 'disabled', remoteCompact: false, responsesLite: 'auto',
      })
      try { writeState(dir, saved) } catch { /* Retain the old file and retry persistence on the next edit. */ }
    }
    return routes
  }

  function preferences(provider: string): ProviderState {
    return saved.get(provider) ?? { provider, enabled: false, transport: configuredTransport(config), fast: 'disabled', remoteCompact: false, responsesLite: 'auto' }
  }
  function capabilities({ provider, profile }: Route): ProviderState {
    const row = { ...preferences(provider) }
    if (profile.cacheRetention === 'none') row.cacheDisabled = true
    return row
  }
  const publicState = (available: Route[]) => ({ providers: available.map(capabilities) })

  function persistent(route: Route, sessionId: string | undefined, model: string) {
    return allowsPersistent(preferences(route.provider), model) && savedModel(route, model) &&
      status.persistent(sessionId, route.provider, model)
  }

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
          if (req.headers?.accept === 'text/event-stream' && new URLSearchParams(req.url?.split('?')[1]).get('steering') === '1') {
            steering.watch(req, res)
            return
          }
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
        if (!isRecord(body) || !validId(body.provider)) {
          sendJson(res, 400, { error: 'Expected a provider' })
          return
        }
        // Re-check the live protocol before applying any edit. A model permission and a
        // session selection are separate commands; neither can implicitly grant the other.
        const available = routes()
        const { provider, model, sessionId } = body
        const route = available.find(candidate => candidate.provider === provider)
        if (!route) {
          sendJson(res, 404, { error: 'Responses provider unavailable' })
          return
        }
        const previous = preferences(provider)
        const next = { ...previous }
        if ('persistent' in body) {
          if (Object.keys(body).length !== 4 || !validId(model) || !validId(sessionId) || typeof body.persistent !== 'boolean') {
            sendJson(res, 400, { error: 'Expected a model, session and Persistent selection' })
            return
          }
          if (body.persistent && (!allowsPersistent(previous, model) || !savedModel(route, model))) {
            sendJson(res, 409, { error: 'Persistent is not enabled for this model' })
            return
          }
          status.select(sessionId, provider, model, body.persistent)
          sendJson(res, 200, { persistent: persistent(route, sessionId, model) })
          return
        }
        if ('modelPreset' in body) {
          if (Object.keys(body).length !== 3 || !validId(model) || !isModelPreset(body.modelPreset)) {
            sendJson(res, 400, { error: 'Expected a model and a Codex preset' })
            return
          }
          if (!previous.enabled || !savedModel(route, model)) {
            sendJson(res, 409, { error: 'Save the model and enable Codex mode first' })
            return
          }
          const presets = { ...previous.modelPresets, [model]: body.modelPreset }
          if (body.modelPreset === 'third-party') delete presets[model]
          if (Object.keys(presets).length) next.modelPresets = presets
          else delete next.modelPresets
        } else if ('allowVideo' in body) {
          if (Object.keys(body).length !== 3 || !validId(model) || typeof body.allowVideo !== 'boolean') {
            sendJson(res, 400, { error: 'Expected a model and a video permission' })
            return
          }
          if (!previous.enabled || !savedModel(route, model)) {
            sendJson(res, 409, { error: 'Save the model and enable Codex mode first' })
            return
          }
          next.videoModels = { ...previous.videoModels, [model]: body.allowVideo }
        } else if ('allowPersistent' in body) {
          if (Object.keys(body).length !== 3 || !validId(model) || typeof body.allowPersistent !== 'boolean') {
            sendJson(res, 400, { error: 'Expected a model and a Persistent permission' })
            return
          }
          if (body.allowPersistent && (!previous.enabled || !savedModel(route, model))) {
            sendJson(res, 409, { error: 'Save the model and enable Codex mode first' })
            return
          }
          const allowed = new Set(previous.persistentModels)
          if (body.allowPersistent) allowed.add(model)
          else allowed.delete(model)
          if (allowed.size) next.persistentModels = [...allowed]
          else delete next.persistentModels
        } else if (Object.keys(body).length < 2 ||
            ('resetModelPresets' in body && body.resetModelPresets !== true) ||
            ('postTurnCompactPercent' in body && !isPostTurnPercent(body.postTurnCompactPercent)) ||
            ('asyncCompactPercent' in body && !isAsyncCompactPercent(body.asyncCompactPercent)) ||
            ('enabled' in body && typeof body.enabled !== 'boolean') ||
            ('remoteCompact' in body && typeof body.remoteCompact !== 'boolean') ||
            ('responsesLite' in body && body.responsesLite !== 'auto' && typeof body.responsesLite !== 'boolean') ||
            ('asyncCompact' in body && typeof body.asyncCompact !== 'boolean') ||
            ('steering' in body && typeof body.steering !== 'boolean') ||
            ('transport' in body && !isTransport(body.transport)) ||
            ('cacheTtl' in body && !isCacheTtl(body.cacheTtl)) ||
            ('fast' in body && !isFastMode(body.fast)) ||
            Object.keys(body).some(key => !['provider', 'enabled', 'transport', 'fast', 'cacheTtl', 'remoteCompact',
              'responsesLite', 'resetModelPresets', 'postTurnCompactPercent', 'asyncCompact', 'asyncCompactPercent', 'steering'].includes(key))) {
          sendJson(res, 400, { error: 'Expected a provider and valid Codex preferences' })
          return
        }
        if (body.resetModelPresets === true) delete next.modelPresets
        if (typeof body.enabled === 'boolean') next.enabled = body.enabled
        if (isTransport(body.transport)) next.transport = body.transport
        if (isFastMode(body.fast)) next.fast = body.fast
        if (body.cacheTtl && body.cacheTtl !== 'default' && route.profile.cacheRetention === 'none') {
          sendJson(res, 409, { error: 'Prompt cache is disabled on this provider' })
          return
        }
        if (body.cacheTtl === 'default') delete next.cacheTtl
        else if (isCacheTtl(body.cacheTtl)) next.cacheTtl = body.cacheTtl
        if (typeof body.remoteCompact === 'boolean') next.remoteCompact = body.remoteCompact
        if (body.responsesLite === 'auto' || typeof body.responsesLite === 'boolean') next.responsesLite = body.responsesLite
        if ((body.asyncCompact && (!next.enabled || !next.remoteCompact)) ||
            (body.steering && (!next.enabled || next.transport === 'sse'))) {
          sendJson(res, 409, { error: 'Enable Codex mode and the required transport or remote compaction first' })
          return
        }
        for (const key of ['asyncCompact', 'steering'] as const) {
          if (body[key] === true) next[key] = true
          else if (body[key] === false) delete next[key]
        }
        if (body.asyncCompact === false) delete next.asyncCompactPercent
        if (isAsyncCompactPercent(body.asyncCompactPercent)) {
          if (body.asyncCompactPercent !== 65 && (!next.enabled || !next.remoteCompact || !next.asyncCompact)) {
            sendJson(res, 409, { error: 'Enable Codex mode, remote compaction and async compaction first' })
            return
          }
          if (body.asyncCompactPercent === 65) delete next.asyncCompactPercent
          else next.asyncCompactPercent = body.asyncCompactPercent
        }
        if (isPostTurnPercent(body.postTurnCompactPercent)) {
          if (body.postTurnCompactPercent && (!next.enabled || !next.remoteCompact)) {
            sendJson(res, 409, { error: 'Enable Codex mode and remote compaction first' })
            return
          }
          if (body.postTurnCompactPercent) next.postTurnCompactPercent = body.postTurnCompactPercent
          else delete next.postTurnCompactPercent
        }
        const updated = new Map(saved).set(provider, next)
        try { writeState(dir, updated) } catch {
          sendJson(res, 500, { error: 'Could not save provider settings' })
          return
        }
        saved = updated
        steering.invalidate(provider)
        for (const listener of changes) listener(provider, previous, next)
        if (!next.enabled) status.revoke(provider)
        else if (body.allowPersistent === false && validId(model)) status.revoke(provider, model)
        if (previous.enabled !== next.enabled || previous.transport !== next.transport) {
          status.reset(provider, next.enabled && next.transport !== 'auto' ? next.transport : undefined)
          closeIdleSockets(provider, socketPool)
        } else if (previous.responsesLite !== next.responsesLite || previous.modelPresets !== next.modelPresets) {
          closeIdleSockets(provider, socketPool)
        }
        if (previous.remoteCompact && !next.remoteCompact) status.closeProgress(provider)
        sendJson(res, 200, publicState(available))
      },
    })
    return () => { steering.dispose(); status.dispose(); unregister() }
  }, 'codex-ws: /codex-ws/state')

  const resetSession = (sessionId: string) => { steering.reset(sessionId); status.resetSession(sessionId) }
  return { routes, preferences, capabilities, persistent, onChange, observe: status.observe, resetSession, compacting: status.compacting, video: status.video, steering }
}
