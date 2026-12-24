import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { Settings } from '../host/config.ts'
import { providerHeaders } from '../host/attribution.ts'
import { record, validId, VIDEO_MAX_BYTES, videoFormats, videoType } from '../shared/contracts.ts'

export type VideoPart = { type: 'input_video_reference'; execution: 'server'; file_id: string }
type Source = (ref: FileAttachmentRef, signal: AbortSignal) => AsyncIterable<Uint8Array>
type Uploaded = { id: string; expires: number }
const lifetime = 86400

/** Stream the verified DSH object, not an agent-supplied path. Never buffer a movie in a WS frame. */
async function upload(read: Source, ref: FileAttachmentRef, settings: Settings, abort?: AbortSignal): Promise<Uploaded> {
  const mime = videoType(ref.name)
  if (!mime || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > VIDEO_MAX_BYTES) {
    throw Error(`视频须为非空文件（${videoFormats}），且不超过 512 MB。`)
  }
  const extension = ref.name.slice(ref.name.lastIndexOf('.') + 1).toLowerCase()
  const timeout = AbortSignal.timeout(settings.streamIdleTimeoutMs)
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout
  const boundary = `dsh-${randomUUID()}`
  const field = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
  const head = Buffer.from(field('purpose', 'user_data') + field('expires_after[anchor]', 'created_at') +
    field('expires_after[seconds]', String(lifetime)) +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="video.${extension}"\r\n` +
    `Content-Type: ${mime}\r\n\r\n`)
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  async function* body() {
    yield head
    let count = 0
    for await (const chunk of read(ref, signal)) {
      signal.throwIfAborted()
      count += chunk.byteLength
      if (count > ref.bytes) throw Error('视频附件长度不一致')
      yield chunk
    }
    if (count !== ref.bytes) throw Error('视频附件不完整')
    yield tail
  }
  signal.throwIfAborted()
  const request: RequestInit & { duplex: 'half' } = {
    method: 'POST', redirect: 'error', duplex: 'half', signal,
    headers: { ...providerHeaders(), originator: 'dsh-codex-ws', authorization: `Bearer ${settings.apiKey}`,
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(head.byteLength + ref.bytes + tail.byteLength) },
    body: Readable.toWeb(Readable.from(body(), { objectMode: false, signal }), { strategy: { highWaterMark: 1 } }) as ReadableStream<Uint8Array>,
  }
  // sseUrl ends in /responses. Keep the configured API prefix exactly as supplied.
  const response = await fetch(new URL('files', settings.sseUrl), request)
  if (!response.ok) {
    await response.body?.cancel()
    throw Error(`视频上传失败（HTTP ${response.status}）：当前渠道的 Files 接口未接受上传。`)
  }
  const file = record(await response.json())
  if (!validId(file.id)) throw Error('视频上传失败：Files 接口未返回文件 ID。')
  const expires = Date.now() + lifetime * 1000
  return { id: file.id, expires: typeof file.expires_at === 'number' ? Math.min(file.expires_at * 1000, expires) : expires }
}

/** Keep IDs, never credentials or bytes. Expired, failed and cancelled uploads are not reused. */
export function createVideoStore(read: Source) {
  const cache = new Map<string, Uploaded>()
  return async (ref: FileAttachmentRef, settings: Settings, provider: string, session: string | undefined,
    signal?: AbortSignal): Promise<VideoPart> => {
    const key = createHash('sha256').update(JSON.stringify([provider, session, settings.source, settings.sseUrl,
      settings.apiKey, ref.attachmentId, videoType(ref.name)])).digest('hex')
    signal?.throwIfAborted()
    let saved = cache.get(key)
    if (!saved || saved.expires <= Date.now() + 60000) {
      saved = await upload(read, ref, settings, signal)
      signal?.throwIfAborted()
    }
    cache.delete(key)
    cache.set(key, saved)
    if (cache.size > 128) cache.delete(cache.keys().next().value ?? '')
    return { type: 'input_video_reference', execution: 'server', file_id: saved.id }
  }
}
