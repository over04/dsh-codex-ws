import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HostContext } from './context.ts'
import { closeIdleSockets } from '../features/transport.ts'
import { isRecord, isTransport, record, TRANSPORTS, type PublicState, type ToggleState } from '../shared/contracts.ts'

const STATE_PATH = '/codex-ws/state'

function stateDir() {
  return join(process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh'), 'codex-ws')
}

function readState() {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(stateDir(), 'state.json'), 'utf8'))
    return record(parsed)
  } catch {
    return {}
  }
}

function writeState(state: Partial<ToggleState>) {
  const dir = stateDir()
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'state.json'), `${JSON.stringify(state, null, 2)}\n`)
}

export function createToggles() {
  const stored = readState()
  const state = {
    transport: isTransport(stored.transport) ? stored.transport : undefined,
    fast: stored.fast === true,
  }
  function persist(patch: Partial<ToggleState>) {
    const next = { ...state, ...patch }
    // An unsuccessful write must not change the in-memory state.
    writeState(next)
    Object.assign(state, next)
    if (next.transport === 'sse') closeIdleSockets()
  }
  return { state, persist }
}

export function registerStateRoute(
  ctx: HostContext, publicState: () => Promise<PublicState>, persistState: (patch: Partial<ToggleState>) => void,
) {
  const { connection } = ctx
  const sendJson = (res: ServerResponse, status: number, payload: unknown) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  }

  /** Answer an untrusted or unauthenticated request; true when it was rejected. */
  const rejected = (req: IncomingMessage, res: ServerResponse) => {
    const rejection = connection?.requestRejection?.(req)
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 4096) {
          reject(new Error('body too large'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: STATE_PATH,
        handler: async (req, res) => {
          try {
            if (rejected(req, res)) return
            if (req.method === 'GET') {
              sendJson(res, 200, await publicState())
              return
            }
            if (req.method !== 'POST') {
              res.statusCode = 405
              res.setHeader('allow', 'GET, POST')
              res.end()
              return
            }
            const body: unknown = JSON.parse(await readBody(req))
            if (!isRecord(body) ||
                (!Object.hasOwn(body, 'transport') && !Object.hasOwn(body, 'fast'))) {
              sendJson(res, 400, { error: 'transport or fast is required' })
              return
            }
            const patch: Partial<ToggleState> = {}
            if (Object.hasOwn(body, 'transport')) {
              const transport = typeof body.transport === 'string' ? body.transport.toLowerCase() : ''
              if (!isTransport(transport)) {
                sendJson(res, 400, { error: `transport must be one of ${TRANSPORTS.join(', ')}` })
                return
              }
              patch.transport = transport
            }
            if (Object.hasOwn(body, 'fast')) {
              if (typeof body.fast !== 'boolean') {
                sendJson(res, 400, { error: 'fast must be a boolean' })
                return
              }
              patch.fast = body.fast
            }
            persistState(patch)
            sendJson(res, 200, await publicState())
          } catch (error) {
            if (!res.headersSent) sendJson(res, 400, { error: error instanceof Error ? error.message : 'bad request' })
            else res.end()
          }
        },
      }),
    `codex-ws: ${STATE_PATH}`,
  )
}
