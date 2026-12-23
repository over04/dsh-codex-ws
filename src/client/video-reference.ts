import { record, VIDEO_MAX_BYTES, videoType } from '../shared/contracts.ts'
import type { WebContext } from './adapter.ts'

export function videoPaths(occurrences: readonly unknown[]) {
  const paths = new Set<string>()
  for (const entry of occurrences) {
    const { source, ref, appearance, invalid } = record(entry)
    if (invalid || source !== 'reference' || appearance !== 'file' || typeof ref !== 'string' || !ref.startsWith('@')) continue
    const path = ref.startsWith('@"') && ref.endsWith('"') ? ref.slice(2, -1) : ref.slice(1)
    if (videoType(path)) paths.add(path)
  }
  return [...paths]
}

/** Only the explicit action on a DSH reference chip may read a workspace video. */
export async function readVideoReference(ctx: WebContext, sessionId: string, path: string, signal: AbortSignal) {
  const files = ctx.remote.workspaceFiles
  const type = videoType(path)
  const name = path.split(/[\\/]/).at(-1)
  if (!type || !name || !files?.readBytes) throw Error('unavailable')
  const parts: BlobPart[] = []
  let offset = 0
  let version: string | undefined
  while (true) {
    signal.throwIfAborted()
    const result = record(await files.readBytes(sessionId, path, { range: { offset } }, signal))
    const page = record(result.value)
    const { data, bytes } = page
    if (result.ok !== true) throw Error(String(record(result.error).code))
    if (page.offset !== offset || !(data instanceof Uint8Array) || typeof page.version !== 'string' ||
      (version !== undefined && version !== page.version) || (!data.length && !page.eof)) throw Error('read')
    if ((typeof bytes === 'number' && bytes > VIDEO_MAX_BYTES) || offset + data.byteLength > VIDEO_MAX_BYTES) throw Error('size')
    version = page.version
    offset += data.byteLength
    parts.push(data.slice())
    if (page.eof) break
  }
  if (!offset) throw Error('empty')
  return new File(parts, name, { type })
}

export function videoFile(file: File): File {
  const type = videoType(file.name)
  // Giving Desktop an ordinary browser File avoids the generic file-to-@path fallback.
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file
}
