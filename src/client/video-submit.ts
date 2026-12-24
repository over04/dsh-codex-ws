import { allowsVideo, record, validId, videoType, VIDEO_MAX_BYTES, type ProviderState } from '../shared/contracts.ts'
import { decorate } from '../shared/decorate.ts'
import { request, sessionDirectory, type WebContext } from './adapter.ts'

interface Sink {
  resolveDraftAttachments(ids: readonly string[]): readonly unknown[]
  sendSession(session: { sessionId: string }, text: string, ids: readonly string[], mode: string, signal: AbortSignal,
    accept?: () => void): Promise<unknown>
}

function hasSink(value: unknown): value is Sink {
  return typeof record(value).sendSession === 'function' && typeof record(value).resolveDraftAttachments === 'function'
}

/** The shared sink covers Enter, the send button, queue and steer. No separate error UI. */
export function registerVideoSubmit(ctx: WebContext, chinese: () => boolean, providers: () => ProviderState[]) {
  const controller = ctx.get?.('conversation')
  if (!hasSink(controller)) return
  const send = controller.sendSession
  ctx.effect(() => decorate(controller, 'sendSession', async function (this: Sink, ...args) {
    const [session, , ids, , signal] = args
    if (!ids.length) return send.apply(this, args)
    const { directory } = sessionDirectory(ctx, session.sessionId)
    const selected = () => record(record(directory?.getSnapshot()).current)
    const { provider } = selected()
    if (!providers().some(row => row.enabled && row.provider === provider)) return send.apply(this, args)
    const videos = this.resolveDraftAttachments(ids).flatMap(value => {
      const entry = record(value)
      const file = record(entry.file)
      return entry.kind === 'file' && typeof file.name === 'string' && videoType(file.name) ? [file] : []
    })
    if (!videos.length) return send.apply(this, args)
    // Re-read for a permission changed in another window; use the selection at submission, not at pick time.
    const rows = await request({ signal })
    signal.throwIfAborted()
    const current = selected()
    const { model } = current
    const row = rows.find(row => row.provider === provider)
    if (!row?.enabled || current.provider !== provider) return send.apply(this, args)
    if (!validId(model) || !allowsVideo(row, model)) {
      return { kind: 'error', text: chinese() ? '当前模型不支持视频，请切换支持视频的模型'
        : 'The current model does not support videos; switch to a model that does' }
    }
    if (videos.some(file => typeof file.size === 'number' && (!file.size || file.size > VIDEO_MAX_BYTES))) {
      return { kind: 'error', text: chinese() ? '视频不能为空或超过 512 MB' : 'Videos must be nonempty and at most 512 MB' }
    }
    return send.apply(this, args)
  }), 'codex-ws: validate videos at the conversation sink')
}
