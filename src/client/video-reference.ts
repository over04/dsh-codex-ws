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

const windowsAbsolute = /^(?:[A-Za-z]:[/\\]|\\\\)/
const absolute = (path: string) => path.startsWith('/') || windowsAbsolute.test(path)

function readLocation(ctx: WebContext, sessionId: string, path: string) {
  // Typert exposes the actual wire parameter on both releases. Do not retry a failed
  // file read with a different coordinate: the two forms may target different hosts.
  const wire = ctx.typert.remotes.get('workspaceFiles/readBytes')?.parameters[1]?.wire
  if (wire === 'path') return path
  if (wire !== 'location') throw Error('unavailable')
  const session = ctx.sessions?.binding(sessionId)?.session
  if (!session) throw Error('unavailable')
  const { id: hostId } = record(session.projections.faceOf('workingDirectoryHost').getSnapshot())
  if (!absolute(path)) {
    const cwd = session.executionWorkingDirectory()
    if (!cwd || !absolute(cwd)) throw Error('unavailable')
    const separator = windowsAbsolute.test(cwd) && cwd.includes('\\') ? '\\' : '/'
    path = cwd.replace(/[/\\]+$/, '') + separator + path.replace(/^(?:\.?[/\\])+/, '')
  }
  return typeof hostId === 'string' && hostId ? { path, hostId } : { path }
}

/** Only the explicit action on a DSH reference chip may read a workspace video. */
export async function readVideoReference(ctx: WebContext, sessionId: string, path: string, signal: AbortSignal) {
  const files = ctx.remote.workspaceFiles
  const type = videoType(path)
  const name = path.split(/[\\/]/).at(-1)
  if (!type || !name || !files?.readBytes) throw Error('unavailable')
  const location = readLocation(ctx, sessionId, path)
  const parts: BlobPart[] = []
  let offset = 0
  let version: string | undefined
  while (true) {
    signal.throwIfAborted()
    const result = record(await files.readBytes(sessionId, location, { range: { offset } }, signal))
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
