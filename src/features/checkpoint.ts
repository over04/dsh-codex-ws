import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { endpoint, type ReplayRoute } from './replay.ts'
import { nonempty } from './wire.ts'

export function isCompaction(item: unknown): item is Fields {
  return isRecord(item) && item.type === 'compaction' && !!nonempty(item.encrypted_content) &&
    (item.status === undefined || item.status === 'completed')
}

/** Keep a bounded recent user prefix alongside the V2 checkpoint, not the old tool transcript. */
export function retainedUsers(input: Fields[]) {
  const retained: Fields[] = []
  // Do not retain the entire range when long user messages dominate it.
  let remaining = 0
  for (const item of input) {
    if (item.role !== 'developer') remaining += JSON.stringify(item).length / 2
    if (remaining >= 16_384) { remaining = 16_384; break }
  }
  for (let i = input.length - 1; i >= 0; i--) {
    const item = input[i]
    if (item.type !== 'message' || item.role !== 'user' || !Array.isArray(item.content)) continue
    if (!item.content.every(part => record(part).type === 'input_text')) continue
    remaining -= JSON.stringify(item).length
    if (remaining < 0) break
    retained.push(item)
  }
  return retained.reverse()
}

/** DSH persists the summary blocks verbatim inside a compact-checkpoint user message.
 * Only the readable text is used by the UI, token meter and unrelated provider adapters. */
export function checkpointBlock(route: ReplayRoute, output: Fields[]) {
  if (!output.every(item => isRecord(item) && nonempty(item.type) &&
      item.type !== 'compaction_trigger' && (item.type !== 'compaction' || isCompaction(item))) ||
      !output.some(isCompaction)) {
    throw Error('Codex 远程压缩未返回有效的加密检查点')
  }
  const text = output.flatMap(item => item.type === 'message' && item.role === 'user' && Array.isArray(item.content)
    ? item.content.flatMap(part => typeof part?.text === 'string' ? [part.text] : []) : [])
  return {
    type: 'text' as const, text: ['[Codex remote compaction]', ...text].join('\n'),
    codexWs: { version: 1, provider: route.provider, model: route.model, endpoint: endpoint(route), source: route.source, output },
  }
}

interface MessageLike { role: string; source?: unknown; content: readonly unknown[] }
function checkpointData(message: MessageLike) {
  if (message.role !== 'user' || record(message.source).kind !== 'compact-checkpoint') return
  for (const block of message.content) {
    const data = record(block).codexWs
    if (isRecord(data)) return data
  }
}

export function hasCheckpoint(message: MessageLike) {
  return checkpointData(message) !== undefined
}

export function replayCheckpoint(message: MessageLike, route: ReplayRoute): Fields[] | undefined {
  const data = checkpointData(message)
  if (!data || data.provider !== route.provider || data.model !== route.model || data.endpoint !== endpoint(route) ||
      data.source !== route.source) return
  if (data.version !== 1 || !Array.isArray(data.output) || !data.output.every(isRecord) || !data.output.some(isCompaction)) {
    throw Error('Codex 远程压缩检查点损坏，已停止发送')
  }
  return data.output
}
