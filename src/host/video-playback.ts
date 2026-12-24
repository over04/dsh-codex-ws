import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { record, validId, videoType } from '../shared/contracts.ts'
import type { HostContext, PresetAgent } from './context.ts'

type Session = NonNullable<PresetAgent['session']>
interface Index { offset: number; messages: Map<string, FileAttachmentRef[]> }

function video(value: unknown): value is FileAttachmentRef {
  const { attachmentId, bytes, name } = record(value)
  return validId(attachmentId) && validId(name) && !!videoType(name) && typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0
}

/** Index only admitted user videos. A client cannot supply a path, storage ID, or file descriptor. */
function indexFor(cache: WeakMap<Session, Index>, session: Session): Index {
  const index = cache.get(session) ?? { offset: 0, messages: new Map<string, FileAttachmentRef[]>() }
  if (index.offset !== session.seq) {
    for (const entry of session.snapshotEvents(index.offset)) {
      const { type, data } = record(entry)
      const inserted = record(data).inserted
      const messages = type === 'user/message' ? [data] : type === 'agent/inbox/spliced' && Array.isArray(inserted) ? inserted : []
      for (const message of messages) {
        const { id, content, role } = record(message)
        if (role !== 'user' || !validId(id) || !Array.isArray(content)) continue
        const files: FileAttachmentRef[] = []
        for (const block of content) {
          const { type, attachment } = record(block)
          if (type === 'file' && video(attachment)) files.push(attachment)
        }
        if (files.length) {
          index.messages.set(id, files)
          const rpc = record(record(message).source).rpcId
          if (validId(rpc)) index.messages.set('request:' + rpc, files)
        }
      }
    }
    index.offset = session.seq
    cache.set(session, index)
  }
  return index
}

export function byteRange(header: string | undefined, size: number) {
  if (header === undefined) return { start: 0, end: size - 1 }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (Number.isSafeInteger(start) && start <= end) return { start, end }
}

export function registerVideoPlayback(ctx: HostContext, signal: AbortSignal, enabled: (provider: string) => boolean) {
  const cache = new WeakMap<Session, Index>()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', auth: 'required', path: '/codex-ws/video',
    async handler(req, res) {
      const reject = (code: number) => { res.statusCode = code; res.end() }
      const rejection = ctx.connection?.requestRejection?.(req)
      if (rejection !== undefined) return reject(rejection)
      if (req.method !== 'GET' && req.method !== 'HEAD') return reject(405)
      const query = new URLSearchParams(req.url?.split('?')[1])
      const id = query.get('sessionId'), message = query.get('message'), index = Number(query.get('index'))
      if (!validId(id) || !validId(message) || !Number.isSafeInteger(index) || index < 0) return reject(400)
      try {
        const agent = ctx.get('agents')?.get(id)
        const session = agent?.session, current = agent?.model?.current()
        if (!session || !current || !enabled(current.provider)) return reject(404)
        const ref = indexFor(cache, session).messages.get(message)?.[index]
        if (!ref) return reject(404)
        const path = ctx.get('attachments')?.fileHostPath?.(ref)
        const mime = videoType(ref.name)
        if (!path || !mime) return reject(404)
        res.setHeader('cache-control', 'private, no-store')
        res.setHeader('x-content-type-options', 'nosniff')
        res.setHeader('content-security-policy', "sandbox; default-src 'none'")
        res.setHeader('content-type', mime)
        res.setHeader('accept-ranges', 'bytes')
        const part = byteRange(req.headers.range, ref.bytes)
        if (!part) {
          res.setHeader('content-range', `bytes */${ref.bytes}`)
          return reject(416)
        }
        if (req.headers.range) {
          res.statusCode = 206
          res.setHeader('content-range', `bytes ${part.start}-${part.end}/${ref.bytes}`)
        }
        res.setHeader('content-length', String(part.end - part.start + 1))
        if (req.method === 'HEAD') { res.end(); return }
        await pipeline(createReadStream(path, part), res, { signal })
      } catch {
        if (!res.headersSent && !res.destroyed) reject(404)
        else res.destroy()
      }
    },
  }), 'codex-ws: authenticated session video playback')
}
