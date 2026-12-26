import { isRecord, record, type Fields } from '../shared/contracts.ts'

// codex-rs 0.180: compact_remote_v2, compact_remote_v2_media and utils/string/truncate.
const RETAINED_TOKENS = 64_000
const IMAGE_TOKENS = Math.ceil(7373 / 4)
export const textTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4)

// The marker is outside the budget. Cut neither half in the middle of a UTF-8 sequence.
function truncate(text: string, tokens: number) {
  const bytes = Buffer.from(text)
  let left = tokens * 2, right = bytes.length - left
  while ((bytes[left] & 0xc0) === 0x80) left--
  while ((bytes[right] & 0xc0) === 0x80) right++
  const marker = `…${Math.ceil(bytes.length / 4) - tokens} tokens truncated…`
  return bytes.toString('utf8', 0, left) + marker + bytes.toString('utf8', right)
}

function partTokens(part: Fields) {
  if (part.type === 'input_image' || part.type === 'codex_image') return IMAGE_TOKENS
  return typeof part.text === 'string' ? textTokens(part.text) : 0
}

// Cost omitted by DSH’s text-only summary meter (which only sees retained user text).
// Never charge transport base64 as text, and avoid double-counting user message text.
export function hiddenTokens(items: readonly Fields[]) {
  let tokens = 0
  for (const item of items) {
    if (item.type === 'compaction' || item.type === 'reasoning') {
      if (typeof item.encrypted_content === 'string') tokens += Math.ceil(Buffer.byteLength(item.encrypted_content) / 12)
      if (item.type === 'reasoning' && Array.isArray(item.summary)) {
        for (const part of item.summary) tokens += partTokens(record(part))
      }
    } else if (item.type === 'message') {
      const isUser = item.role === 'user'
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          const entry = record(part)
          if (entry.type === 'codex_image' || entry.type === 'input_image') tokens += IMAGE_TOKENS
          else if (!isUser && typeof entry.text === 'string') tokens += textTokens(entry.text)
        }
      } else if (!isUser && typeof item.content === 'string') {
        tokens += textTokens(item.content)
      }
    } else if (item.type === 'function_call') {
      if (typeof item.name === 'string') tokens += textTokens(item.name)
      if (typeof item.arguments === 'string') tokens += textTokens(item.arguments)
    } else if (item.type === 'function_call_output') {
      if (typeof item.output === 'string') tokens += textTokens(item.output)
      else if (Array.isArray(item.output)) {
        for (const part of item.output) tokens += partTokens(record(part))
      }
    } else if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === 'codex_image' || part?.type === 'input_image') tokens += IMAGE_TOKENS
      }
    }
  }
  return tokens
}

// User attribution is decided by the projector, never by looking for reminder tags in text.
export function retainedUsers(userItems: readonly Fields[], budget = RETAINED_TOKENS) {
  const retained: Fields[] = []
  for (let i = userItems.length - 1; i >= 0 && budget > 0; i--) {
    const item = userItems[i]
    if (item.type !== 'message' || item.role !== 'user' || !Array.isArray(item.content)) continue
    const parts: unknown[] = item.content
    const content = parts.filter((part): part is Fields => isRecord(part) && (part.type === 'codex_image' ||
      (part.type === 'input_text' && typeof part.text === 'string')))
    if (!content.length) continue
    const cost = Math.max(1, content.reduce((sum, part) => sum + partTokens(part), 0))
    if (cost <= budget) {
      retained.push(content.length === parts.length ? item : { ...item, content })
      budget -= cost
      continue
    }
    // Media boundaries retain the newest suffix. Text-only messages spend in source order.
    const media = content.some(part => part.type === 'codex_image')
    const boundary: Fields[] = []
    for (const part of media ? content.reverse() : content) {
      if (!budget) break
      const charge = partTokens(part)
      if (charge <= budget) boundary.push(part)
      else if (typeof part.text === 'string') boundary.push({ ...part, text: truncate(part.text, budget) })
      budget = Math.max(0, budget - charge)
    }
    if (boundary.length) retained.push({ ...item, content: media ? boundary.reverse() : boundary })
    break
  }
  return retained.reverse()
}

// Only rewrite the consecutive result suffix on the temporary compaction input.
// Earlier model-visible items and call IDs remain byte-for-byte reusable.
export function trimToolSuffix(input: Fields[], excess: number) {
  const replacement = 'Output exceeded the available model context and was truncated'
  const result = input.slice()
  for (let i = result.length - 1; i >= 0 && excess > 0; --i) {
    const item = result[i]
    if (item.type !== 'function_call_output') break
    const cost = typeof item.output === 'string' ? textTokens(item.output) : Array.isArray(item.output)
      ? item.output.reduce<number>((total, part) => total + partTokens(record(part)), 0) : 0
    excess -= cost - textTokens(replacement)
    result[i] = { ...item, output: replacement }
  }
  return excess > 0 ? undefined : result
}
