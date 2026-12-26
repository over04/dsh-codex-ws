import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { endpoint, type ReplayRoute } from './replay.ts'
import type { RequestPath } from './transport.ts'
import { nonempty } from './wire.ts'
import { readClock, type TurnClock } from './persistent.ts'

export function isCompaction(item: unknown): item is Fields {
  return isRecord(item) && item.type === 'compaction' && !!nonempty(item.encrypted_content) &&
    (item.status === undefined || item.status === 'completed')
}

/** DSH persists the summary blocks verbatim inside a compact-checkpoint user message.
 * Only the readable text is used by the UI, token meter and unrelated provider adapters. */
export function checkpointBlock(route: ReplayRoute, output: Fields[], requestPath?: RequestPath | 'compact',
  windowNumber = 1, coveredAnswer?: string, clock?: TurnClock) {
  if (!output.every(item => isRecord(item) && nonempty(item.type) &&
      item.type !== 'compaction_trigger' && (item.type !== 'compaction' || isCompaction(item))) ||
      !output.some(isCompaction) || (requestPath === 'compact' && output.some(item =>
        Array.isArray(item.content) && item.content.some(part => part?.type === 'codex_image')))) {
    throw Error('Codex 远程压缩未返回有效的加密检查点')
  }
  const text = output.flatMap(item => item.type === 'message' && item.role === 'user' && Array.isArray(item.content)
    ? item.content.flatMap(part => typeof part?.text === 'string' ? [part.text] : []) : [])
  return {
    type: 'text' as const, text: text.join('\n'),
    codexWs: { version: 1, provider: route.provider, model: route.model, endpoint: endpoint(route), source: route.source,
      requestPath, windowNumber, ...(coveredAnswer ? { coveredAnswer } : {}),
      ...(clock ? { clock } : {}),
      ...(requestPath && requestPath !== 'compact' ? { userPrefixOnly: true } : {}), output },
  }
}

interface MessageLike { role: string; source?: unknown; content: readonly unknown[] }
export function checkpointData(message: MessageLike) {
  if (message.role !== 'user' || record(message.source).kind !== 'compact-checkpoint') return
  for (const block of message.content) {
    const data = record(block).codexWs
    if (isRecord(data)) return data
  }
}

export function replayCheckpoint(message: MessageLike, route: ReplayRoute, userItems?: Fields[]) {
  const data = checkpointData(message)
  if (!data || data.provider !== route.provider || data.endpoint !== endpoint(route) || data.source !== route.source) return
  // A V2 handoff on a model downshift is written by the old model for the new one.
  // Never transfer an arbitrary server-authored window or opaque reasoning across models.
  if (data.model !== route.model && data.userPrefixOnly !== true) return
  if (data.version !== 1 || !Array.isArray(data.output) || !data.output.every(isRecord) || !data.output.some(isCompaction) ||
      data.output.some(item => item.type === 'compaction_trigger' || (item.type === 'compaction' && !isCompaction(item)))) {
    throw Error('Codex 远程压缩检查点损坏，已停止发送')
  }
  // Legacy and server-authored windows have no reliable per-item user attribution.
  // Keep their whole input for replay, not a second copy under the next checkpoint.
  if (data.userPrefixOnly === true) userItems?.push(...data.output.filter(item => item.role === 'user'))
  const windowNumber = typeof data.windowNumber === 'number' && Number.isSafeInteger(data.windowNumber) && data.windowNumber > 0
    ? data.windowNumber : 1
  return { output: data.output, windowNumber, sameModel: data.model === route.model,
    coveredAnswer: data.coveredAnswer, clock: readClock(data.clock) }
}
