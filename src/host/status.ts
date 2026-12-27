import type { IncomingMessage, ServerResponse } from 'node:http'
import { allowsPersistent, allowsVideo, type ActiveTransport, type ProviderState, type RecoveryNotice, type ResponseTiming, type VideoRead } from '../shared/contracts.ts'

const keyOf = (sessionId: string, provider: string, model: string) => JSON.stringify([sessionId, provider, model])
type Selection = { provider: string; model: string }
type Reading = { sessionId: string; provider: string; transport: ActiveTransport; timing?: ResponseTiming | null; notice: RecoveryNotice | null }
const writeTiming = (res: ServerResponse, timing: ResponseTiming | null) =>
  res.write('event: timing\ndata: ' + JSON.stringify(timing) + '\n\n')
const writeNotice = (res: ServerResponse, notice: RecoveryNotice | null) =>
  res.write('event: recovery\ndata: ' + JSON.stringify(notice) + '\n\n')

/** Ephemeral transport and remote progress signals, never model content. */
export function createTransportStatus() {
  const recent = new Map<string, Reading>()
  const viewers = new Map<ServerResponse, Selection & { key: string; sessionId: string; modes: boolean; video: boolean }>()
  // Per-session choices stay in the host, never in the provider defaults or a browser profile.
  const selected = new Map<string, Selection>()
  const remote = new Set<string>()
  const progress = new Map<ServerResponse, { provider: string; key: string }>()

  function persistent(sessionId: string | undefined, provider: string, model: string) {
    const choice = sessionId ? selected.get(sessionId) : undefined
    return choice?.provider === provider && choice.model === model
  }

  function notifyMode(res: ServerResponse, sessionId: string, provider: string, model: string) {
    res.write('event: persistent\ndata: ' + persistent(sessionId, provider, model) + '\n\n')
  }

  function select(sessionId: string, provider: string, model: string, enabled: boolean) {
    if (enabled) selected.set(sessionId, { provider, model })
    else if (persistent(sessionId, provider, model)) selected.delete(sessionId)
    for (const [res, target] of viewers) {
      if (target.modes && target.sessionId === sessionId) notifyMode(res, sessionId, target.provider, target.model)
    }
  }

  function revoke(provider: string, model?: string) {
    for (const [id, choice] of selected) {
      if (choice.provider === provider && (!model || choice.model === model)) select(id, provider, choice.model, false)
    }
  }

  function compacting(sessionId: string, provider: string, id: string) {
    const key = JSON.stringify([sessionId, provider, id])
    const publish = (active: boolean) => {
      if (active) remote.add(key)
      else remote.delete(key)
      for (const [res, target] of progress) {
        if (target.key === key) res.write('data: ' + active + '\n\n')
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
    const provider = query.get('provider')
    const row = providers.find(candidate => candidate.enabled && candidate.provider === provider)
    if (sessionId && provider && compaction && row?.remoteCompact) {
      const key = JSON.stringify([sessionId, provider, compaction])
      openStream(res, remote.has(key))
      progress.set(res, { provider, key })
      res.once('close', () => progress.delete(res))
      return
    }
    const model = query.get('model')
    const modes = !!model && query.get('persistent') === '1' && allowsPersistent(row, model)
    const video = !!model && query.get('video') === '1' && allowsVideo(row, model)
    const recovery = query.get('recovery') === '1'
    if (!sessionId || !provider || !model || !row || (!video && !modes && !recovery && row.transport !== 'auto')) {
      res.statusCode = 204
      res.end()
      return
    }
    const key = keyOf(sessionId, provider, model)
    openStream(res, row.transport === 'auto' ? recent.get(key)?.transport ?? 'websocket' : row.transport)
    const notice = recent.get(key)?.notice
    if (notice) writeNotice(res, notice)
    const timing = recent.get(key)?.timing
    if (timing) writeTiming(res, timing)
    if (modes) notifyMode(res, sessionId, provider, model)
    viewers.set(res, { key, provider, model, sessionId, modes, video })
    res.once('close', () => viewers.delete(res))
  }

  function video(sessionId: string, provider: string, model: string) {
    const key = keyOf(sessionId, provider, model)
    return (read: VideoRead | null) => {
      for (const [res, viewer] of viewers) {
        if (viewer.key === key && viewer.video) res.write('event: video\ndata: ' + JSON.stringify(read) + '\n\n')
      }
    }
  }

  function observe({ sessionId, provider, model, purpose }: {
    sessionId?: string; provider: string; model: string; purpose?: string
  }) {
    // Background tasks such as compaction must not replace the conversation's status.
    if (!sessionId || purpose) return
    const key = keyOf(sessionId, provider, model)
    const last = recent.get(key)
    const current: Reading = { sessionId, provider, transport: last?.transport ?? 'websocket', notice: last?.notice ?? null }
    recent.delete(key)
    recent.set(key, current)
    if (recent.size > 256) recent.delete(recent.keys().next().value ?? '')
    const recovery = (notice: RecoveryNotice | null) => {
      if (recent.get(key) !== current || current.notice === notice) return
      current.notice = notice
      for (const [res, target] of viewers) if (target.key === key) writeNotice(res, notice)
    }
    recovery(null)
    const timing = (value: ResponseTiming | null) => {
      if (recent.get(key) !== current) return
      current.timing = value
      for (const [res, target] of viewers) if (target.key === key) writeTiming(res, value)
    }
    if (last?.timing) timing(null)
    return Object.assign((transport: ActiveTransport) => {
      if (recent.get(key) !== current || current.transport === transport) return
      current.transport = transport
      publish(key, transport)
    }, { recovery, timing })
  }

  function resetSession(sessionId: string) {
    for (const [key, value] of recent) {
      if (value.sessionId !== sessionId) continue
      recent.delete(key)
      for (const [res, target] of viewers) if (target.key === key) {
        writeNotice(res, null)
        if (value.timing) writeTiming(res, null)
      }
      publish(key, 'websocket')
    }
  }

  function closeProgress(provider: string) {
    for (const [res, target] of progress) if (target.provider === provider) res.end()
  }

  function reset(provider: string, mode?: ActiveTransport) {
    closeProgress(provider)
    for (const [key, value] of recent) {
      if (value.provider === provider) recent.delete(key)
    }
    // A different browser may have changed this provider from auto to a fixed transport.
    for (const [res, target] of viewers) {
      if (target.provider === provider) res.end(mode ? 'data: ' + mode + '\n\n' : undefined)
    }
  }

  return {
    observe, reset, resetSession, watch, compacting, closeProgress, persistent, select, revoke, video,
    dispose() {
      selected.clear()
      for (const res of progress.keys()) res.end()
      progress.clear()
      remote.clear()
      for (const res of viewers.keys()) res.end()
      viewers.clear()
      recent.clear()
    },
  }
}
