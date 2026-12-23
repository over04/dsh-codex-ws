/** DSH GenerateOptions → Responses input shared by WebSocket and SSE. */

import { createHash, randomUUID } from 'node:crypto'
import type { FileAttachmentRef, ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, GenerateOptions, RequestMessage } from '@deepseek-ai/dsh-llm'
import { assistantText, isTimingItem, readSignature, reasoningItem, replayBlocks, replayTiming, wireCallId } from './replay.ts'
import type { Settings } from '../host/config.ts'
import { record, validId, videoType, type Fields, type Transport, type VideoRead } from '../shared/contracts.ts'
import type { createVideoStore, VideoPart } from './video.ts'
import type { CreateBody } from './wire.ts'
import { replayCheckpoint } from './checkpoint.ts'

export { ResponseStreamMapper } from './mapper.ts'
export { classifyFailure, errorFinish, abortedFinish } from './failure.ts'

type ImagePart = { type: 'input_image'; image_url: string }
type InputPart = ImagePart | VideoPart | { type: 'input_text'; text: string }
type Block = ContentBlock | ImagePart | VideoPart
type ProjectedMessage = {
  role: RequestMessage['role']
  content: readonly Block[]
  source?: unknown
  toolCallId?: string
  isError?: boolean
}
type ProjectedOptions = Omit<GenerateOptions, 'messages'> & { messages: ProjectedMessage[]; videos?: Map<string, VideoOrigin> }
export type VideoOrigin = Pick<VideoRead, 'message' | 'index' | 'name'>
export interface Projection {
  profile?: Fields
  resolvePath(attachment: FileAttachmentRef): string | undefined
  modelInfo(): Promise<{ inputModalities?: readonly string[] }>
  readImage(ref: ImageAttachmentRef): Promise<RequestImageAttachment>
  readVideo?: ReturnType<typeof createVideoStore>
  imageLimits(): Fields
}

/** Stable, provider-acceptable cache key from a session id (≤64 chars of [A-Za-z0-9_-]). */
export function promptCacheKey(sessionId?: string, purpose?: string) {
  if (!sessionId) return
  if (!purpose && /^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return sessionId
  return createHash('sha256').update(JSON.stringify([sessionId, purpose])).digest('hex')
}

/** Respect the DSH channel's model-specific wire spelling without escalating unknown levels. */
export function wireEffort(effort: unknown, mapping?: unknown) {
  if (mapping === false || effort === undefined || effort === null || effort === '') return
  const mapped = typeof effort === 'string' ? record(mapping)[effort] : undefined
  if (typeof mapped === 'string' && mapped) return mapped
  if (effort === 'off') return
  if (typeof effort === 'string' && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return effort
  throw Object.assign(new Error('Unknown Responses reasoning effort'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
}

/** Join the text blocks of one message. */
function joinText(content: readonly Block[]) {
  return content
    .map(block => block?.type === 'text' && typeof block.text === 'string' ? block.text : '')
    .join('')
}

/** Keep text-only payloads stable for replay and preserve mixed content order. */
function inputParts(blocks: readonly Block[]): InputPart[] {
  if (!blocks.some((block) => block?.type === 'input_image' || block?.type === 'input_video_reference')) {
    const text = joinText(blocks)
    return text ? [{ type: 'input_text', text }] : []
  }
  return blocks.flatMap<InputPart>((block) => {
    if (block?.type === 'input_image' || block?.type === 'input_video_reference') return [block]
    return block?.type === 'text' && block.text ? [{ type: 'input_text', text: block.text }] : []
  })
}

/**
 * Build the complete canonical payload. The WebSocket transport may replace its input
 * with a verified suffix and previous_response_id on a retained session connection.
 * Keeping this full body available permits safe reconstruction after connection loss.
 */
export function buildCreateBody(
  settings: Pick<Settings, 'verbosity' | 'fast' | 'persistent'> & Partial<Pick<Settings, 'baseURL' | 'source'>>,
  options: ProjectedOptions,
  { transport, profile = {}, userItems }: { transport: Transport; profile?: Fields; userItems?: Fields[] },
) {
  if (options.stop?.length) {
    throw Object.assign(new Error('Responses does not support stop sequences'), { code: 'UNSUPPORTED_OPTION' })
  }
  const messages = Array.isArray(options.messages) ? options.messages : []
  const persistent = settings.persistent === true && !options.purpose
  const instructions = []
  let index = 0
  for (; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role !== 'system') break
    const text = joinText(message.content)
    if (text.length > 0) instructions.push(text)
  }
  if (typeof options.system === 'string' && options.system.length > 0) instructions.unshift(options.system)

  const items: Fields[] = []
  // Top-level instructions bypass prompt caching on GPT-6.2+ and aren't carried by previous_response_id.
  if (instructions.length > 0) items.push(messageItem('developer', instructions.join('\n\n')))
  for (; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message) continue
    const blocks: readonly Block[] = Array.isArray(message.content) ? message.content : []
    switch (message.role) {
      case 'system':
      case 'developer': {
        const text = joinText(message.content)
        if (text.length > 0) items.push(messageItem('developer', text))
        break
      }
      case 'user': {
        const window = replayCheckpoint(message, {
          provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source,
        }, userItems)
        if (window) {
          items.push(...(persistent ? window : window.filter(item => !isTimingItem(item))))
          break
        }
        const content = inputParts(blocks)
        if (content.length > 0) {
          const item = { type: 'message', role: 'user', content }
          items.push(item)
          // DSH also represents injected reminders as user messages. Send them intact,
          // but do not copy them into the next window as requests from the user.
          if (message.source == null || record(message.source).kind === 'user') userItems?.push(item)
        }
        break
      }
      case 'assistant': {
        const replay = replayBlocks(message.source, {
          provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source,
        }, blocks)
        for (const [i, block] of blocks.entries()) {
          if (persistent) items.push(...replayTiming(replay[i]?.codexWsBefore))
          if (block.type === 'text' && block.text) {
            items.push(assistantText(block.text, readSignature(replay[i]?.textSignature).phase))
          } else if (block.type === 'reasoning') {
            const item = reasoningItem(readSignature(replay[i]?.thinkingSignature))
            if (item) items.push(item)
          } else if (block.type === 'tool-call') {
            items.push({
              type: 'function_call', call_id: wireCallId(block.id), name: block.name,
              arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {}),
            })
          }
          if (persistent) items.push(...replayTiming(replay[i]?.codexWsAfter))
        }
        break
      }
      case 'tool': {
        const parts = inputParts(blocks)
        let output: InputPart[] | string = parts
        if (!parts.length) output = message.isError ? '(tool error)' : '(no output)'
        else if (parts.length === 1 && parts[0].type === 'input_text') output = parts[0].text
        items.push({ type: 'function_call_output', call_id: wireCallId(message.toolCallId ?? ''), output })
        break
      }
      default:
        break
    }
  }
  if (items.length === 0) items.push(messageItem('user', '(empty request)'))

  const tools = (Array.isArray(options.tools) ? options.tools : [])
    .filter((tool) => tool && typeof tool.name === 'string' && tool.name.length > 0 && tool.deferLoading !== true)
    .map((tool) => ({
      type: 'function',
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: tool.parameters ?? { type: 'object', properties: {} },
      strict: false,
    }))

  const declared = Array.isArray(profile.models) ? profile.models.find(model => record(model).id === options.model) : undefined
  const modelProfile = declared ?? record(profile.modelOverrides)[options.model]
  // The public Responses API takes a deadline instead of a fixed effort. Never
  // override the user's mapping or mutate the model's ordinary tool definitions.
  const effort = persistent ? undefined : wireEffort(options.reasoningEffort ?? profile.reasoning, record(modelProfile).reasoningEfforts)
  const reasoning = persistent ? { experimental: { persistent: { deadline: '24h' } } }
    : effort === undefined ? undefined : effort === 'none' ? { effort } : { effort, summary: 'auto' }
  const declarations: Fields[] = persistent ? [...tools, { type: 'clock' }] : tools
  if (items.some(item => item.role === 'user' && Array.isArray(item.content) &&
    item.content.some(part => record(part).type === 'input_video_reference'))) {
    declarations.push({ type: 'video_read', execution: 'server' })
  }
  const body: CreateBody = {
    model: options.model,
    ...(settings.fast === 'fast' ? { service_tier: 'priority' } : {}),
    ...(settings.fast === 'ultrafast' ? { service_tier: 'ultrafast' } : {}),
    store: false,
    input: items,
    tools: declarations.length > 0 ? declarations : undefined,
    tool_choice: declarations.length > 0 ? 'auto' : undefined,
    parallel_tool_calls: true,
    include: ['reasoning.encrypted_content'],
    ...(profile.cacheRetention !== 'none' ? { prompt_cache_key: promptCacheKey(options.sessionId, options.purpose) } : {}),
    ...(options.maxTokens !== undefined ? { max_output_tokens: Math.max(16, Math.floor(options.maxTokens)) } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(settings.verbosity.length > 0 ? { text: { verbosity: settings.verbosity } } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
  if (transport === 'sse') body.stream = true
  return { body, requestId: randomUUID() }
}

function messageItem(role: 'developer' | 'user', text: string) {
  return { type: 'message', role, content: [{ type: 'input_text', text }] }
}

// ---------------------------------------------------------------------------------------------
// Adapter-boundary projection
// ---------------------------------------------------------------------------------------------

/**
 * Text handle for one file block, mirroring the harness adapter projection the
 * openai route would have applied (dsh-llm fileHandleText): the model is told
 * where the verbatim copy lives instead of receiving the raw file.
 */
export function fileHandleText(attachment: FileAttachmentRef, readonlyPath?: string) {
  const digest = String(attachment.attachmentId).slice(7, 15)
  const identity = `File ${JSON.stringify(attachment.name)} (${attachment.bytes} bytes, sha256:${digest})`
  if (readonlyPath === undefined) {
    return `[${identity} was uploaded, but the current execution environment cannot access a readable path. Report that limitation if its contents are needed; do not claim to have read it.]`
  }
  return `[${identity}: verbatim read-only copy saved at ${JSON.stringify(readonlyPath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`
}

/** Image placeholder for a text-only wire path (dsh-llm textOnlyImageText). */
export const textOnlyImageText = (attachment: ImageAttachmentRef) =>
  `[image omitted because this model accepts text only; attachment sha256:${String(attachment.attachmentId).slice(7, 15)}]`

/**
 * The `llm/stream` waterfall sits just above `adapterStream`, so an intercepting
 * listener must reproduce the boundary projections a dedicated channel got for
 * free. Files use execution-world handles. User and tool images use the host
 * attachment store. Tool-change blocks are represented by the current tool
 * declarations, while developer text stays at its original history position.
 */
export async function projectOptions(options: GenerateOptions, { resolvePath, modelInfo, readImage, imageLimits, readVideo }: Projection,
  settings?: Settings): Promise<ProjectedOptions> {
  const messages: ProjectedMessage[] = []
  const videos = new Map<string, VideoOrigin>()
  const images = new Map<string, ImagePart>()
  const lengths: number[] = []
  let supportsImages
  let changed = false
  for (const message of options.messages) {
    options.signal?.throwIfAborted()
    if (!message) continue
    let content: readonly Block[] = message.content
    if (Array.isArray(content)) {
      let next: Block[] | null = null
      let videoIndex = 0
      for (const [index, block] of message.content.entries()) {
        if (block?.type === 'file') {
          next ??= content.slice(0, index)
          const ref = block.attachment
          const source = record(record(message).source).kind
          if (settings && readVideo && !options.purpose && message.role === 'user' &&
              (source === undefined || source === 'user' || source === 'retry') && videoType(ref.name)) {
            const part = await readVideo(ref, settings, options.provider, options.sessionId, options.signal)
            next.push(part)
            const id = record(message).id
            if (validId(id)) videos.set(part.file_id, { message: id, index: videoIndex++, name: ref.name })
          } else next.push({ type: 'text', text: fileHandleText(ref, resolvePath(ref)) })
        } else if (block?.type === 'image') {
          next ??= content.slice(0, index)
          options.signal?.throwIfAborted()
          const ref = block.attachment
          if (block.offloaded === true) {
            next.push({ type: 'text', text: `[image omitted to fit request image limits; attachment ${ref.attachmentId}]` })
            continue
          }
          supportsImages ??= (await modelInfo()).inputModalities?.includes('image') ?? true
          options.signal?.throwIfAborted()
          if (!supportsImages) {
            next.push({ type: 'text', text: textOnlyImageText(ref) })
            continue
          }
          if (message.role !== 'user' && message.role !== 'tool') {
            throw new Error(`Unsupported image in ${message.role} message`)
          }
          let part = images.get(ref.attachmentId)
          if (!part) {
            const { data, mediaType } = await readImage(ref)
            const encoded = Buffer.from(data).toString('base64')
            part = { type: 'input_image', image_url: `data:${mediaType};base64,${encoded}` }
            images.set(ref.attachmentId, part)
          }
          lengths.push(part.image_url.length - part.image_url.indexOf(',') - 1)
          next.push(part)
        } else {
          next?.push(block)
        }
      }
      if (next !== null) content = next
    }
    if (content !== message.content) changed = true
    messages.push(content === message.content ? message : { ...message, content })
  }
  if (lengths.length) checkImageLimits(lengths, imageLimits())
  const tools = Array.isArray(options.tools) && options.tools.some((tool) => tool?.deferLoading === true)
    ? options.tools.map((tool) => {
        if (tool?.deferLoading !== true) return tool
        const { deferLoading: _deferLoading, ...rest } = tool
        return rest
      })
    : options.tools
  if (tools !== options.tools) changed = true
  return changed ? { ...options, messages, tools, ...(videos.size ? { videos } : {}) } : options
}

/** Match llm-pi-ai's per-request bounds, counting each retained occurrence. */
function checkImageLimits(lengths: number[], limits: Fields) {
  const positive = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback
  const maxImages = positive(limits.maxRequestImages, 50)
  const maxBytes = positive(limits.maxRequestImageBytes, 20 * 1024 * 1024)
  const quantum = positive(limits.imageOffloadCountQuantum, Math.min(10, maxImages))
  const excess = Math.max(0, lengths.length - maxImages)
  const minimum = Math.ceil(excess / quantum) * quantum
  let bytes = lengths.reduce((sum, n) => sum + n, 0)
  let count = 0
  while (count < lengths.length && (count < minimum || bytes > maxBytes)) {
    bytes -= lengths[count++]
  }
  if (count > 0) {
    throw Object.assign(new Error(`Request images exceed the route budget; offload ${count} oldest image occurrence(s).`),
      { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: count })
  }
}
