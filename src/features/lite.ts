import { createHash } from 'node:crypto'
import { record, type Fields } from '../shared/contracts.ts'
import type { Settings } from '../host/config.ts'
import type { CreateBody } from './wire.ts'

export const RESPONSES_LITE_HEADER = 'x-openai-internal-codex-responses-lite'
export const WS_RESPONSES_LITE_METADATA_KEY = 'ws_request_header_x_openai_internal_codex_responses_lite'

/**
 * Defaults to the latest GPT Codex protocol (Responses Lite, e.g. gpt-6.3-astra)
 * for every model on the provider unless explicitly disabled in provider settings
 * or automatically downgraded after a pre-work protocol rejection.
 */
export function usesResponsesLite(settings: Pick<Settings, 'responsesLite' | 'standardResponses'>) {
  return settings.responsesLite !== false && !settings.standardResponses
}

/** Deterministic RFC 4122 UUIDv5 scoped to the thread, matching Codex thread-context-ids. */
export function idByContent(thread: string, kind: 'at' | 'msg', content: string) {
  const namespace = createHash('sha256').update(thread).digest().subarray(0, 16)
  const digest = createHash('sha1').update(namespace).update(content, 'utf8').digest().subarray(0, 16)
  digest[6] = (digest[6] & 0x0f) | 0x50
  digest[8] = (digest[8] & 0x3f) | 0x80
  const hex = digest.toString('hex')
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  return `${kind}_${uuid}`
}

/**
 * Mirror Codex `create_tools_json_for_responses_lite`: group function tools under the
 * default `functions` namespace and keep non-function hosted tools alongside it.
 */
export function additionalToolsItem(thread: string | undefined, declarations: readonly Fields[]): Fields | undefined {
  if (!declarations.length) return
  const members: Fields[] = []
  const toolsJson: Fields[] = []
  let functionsIndex: number | undefined
  for (const tool of declarations) {
    if (tool.type === 'function') {
      functionsIndex ??= toolsJson.length
      members.push(tool)
    } else {
      toolsJson.push(tool)
    }
  }
  if (functionsIndex !== undefined && members.length) {
    toolsJson.splice(functionsIndex, 0, {
      type: 'namespace',
      name: 'functions',
      description: '',
      tools: members,
    })
  }
  return {
    type: 'additional_tools',
    ...(thread ? { id: idByContent(thread, 'at', JSON.stringify(toolsJson)) } : {}),
    role: 'developer',
    tools: toolsJson,
  }
}

export function hasAdditionalToolType(body: CreateBody, toolType: string) {
  return Array.isArray(body.input) && body.input.some(item =>
    item.type === 'additional_tools' && Array.isArray(item.tools) &&
    item.tools.some(tool => record(tool).type === toolType))
}

// Only negotiate standard Responses after an explicit pre-work protocol rejection.
export class LiteRejected extends Error {}
export function liteRejected(body: CreateBody, message: unknown, status?: number, param?: unknown) {
  if ((status && status !== 400 && status !== 422) || typeof message !== 'string') return false
  const text = typeof param === 'string' && param ? `${param} ${message}` : message
  if (!/(?:unsupported|not supported|invalid|unknown|unrecognized|not allowed|unexpected|extra_forbidden|unpermitted|not permitted)/i.test(text)) return false
  // The caller checks the actual Lite request flag. A tool-free model with reasoning
  // disabled can send just the HTTP header or the equivalent WS metadata entry.
  if (/responses[._ -]?lite/i.test(text)) return true
  const hasLite = body.input.some(item => item.type === 'additional_tools' ||
    (item.type === 'function_call' && !!item.namespace)) ||
    record(body.reasoning).context === 'all_turns' ||
    (Array.isArray(body.include) && body.include.includes('output.encrypted_content'))
  return hasLite && /(?:additional_tools|output\.encrypted_content|reasoning\.context|all_turns|namespace)/i.test(text)
}

export function useStandardResponses(settings: Settings, error: unknown): Settings {
  if (!(error instanceof LiteRejected) || settings.standardResponses) throw error
  settings.rememberStandardResponses?.()
  return { ...settings, standardResponses: true }
}
