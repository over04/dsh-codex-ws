/** DSH GenerateOptions → Responses input shared by WebSocket and SSE. */

import { randomUUID } from 'node:crypto'
import { promptCacheKey } from './routing.ts'
import type { FileAttachmentRef, ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock, GenerateOptions, RequestMessage } from '@deepseek-ai/dsh-llm'
import { assistantText, isTimingItem, readSignature, reasoningItem, replayBlocks, replayTiming, wireCallId } from './replay.ts'
import type { Settings } from '../host/config.ts'
import { record, validId, videoType, type Fields, type Transport, type VideoRead } from '../shared/contracts.ts'
import type { createVideoStore, VideoPart } from './video.ts'
import type { CreateBody } from './wire.ts'
import { nonempty } from './wire.ts'
import { replayCheckpoint } from './checkpoint.ts'
import { fingerprint } from './continuation.ts'
import { additionalToolsItem, idByContent, usesResponsesLite } from './lite.ts'
import { modelInfo } from './model-info.ts'
import { clockMessage, codexClockBody, readClock, type TurnClock } from './persistent.ts'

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
type ProjectedOptions = Omit<GenerateOptions, 'messages'> & {
  messages: ProjectedMessage[]
  videos?: Map<string, VideoOrigin>
  imageRefs?: Map<ImagePart, ImageAttachmentRef>
  restoredImages?: Map<unknown, InputPart>
}
export type VideoOrigin = Pick<VideoRead, 'message' | 'index' | 'name'>
export interface Projection {
  profile?: Fields
  resolvePath(attachment: FileAttachmentRef): string | undefined
  modelInfo(): Promise<{ inputModalities?: readonly string[] }>
  readImage(ref: ImageAttachmentRef): Promise<RequestImageAttachment>
  readVideo?: ReturnType<typeof createVideoStore>
  imageLimits(): Fields
}

export { promptCacheKey } from './routing.ts'

/** Respect the DSH channel's model-specific wire spelling without escalating unknown levels. */
export function wireEffort(effort: unknown, mapping?: unknown) {
  if (mapping === false || effort === undefined || effort === null || effort === '') return
  const mapped = typeof effort === 'string' ? record(mapping)[effort] : undefined
  if (mapped === null) return
  if (typeof mapped === 'string' && mapped) return mapped
  if (effort === 'off') return
  if (typeof effort === 'string' && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return effort
  throw Object.assign(new Error('Unknown Responses reasoning effort'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
}

/** Join the text blocks of one message. */
export function systemText(content: readonly Block[]) {
  return content.flatMap(part => part.type === 'text' && part.text ? [part.text] : []).join('\n\n')
}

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
  settings: Pick<Settings, 'modelPreset' | 'verbosity' | 'fast' | 'persistent' | 'localClock' | 'cacheTtl' | 'responsesLite' | 'standardResponses'> & Partial<Pick<Settings, 'baseURL' | 'source'>>,
  options: ProjectedOptions,
  { transport, profile = {}, userItems }: { transport: Transport; profile?: Fields; userItems?: Fields[] },
) {
  if (options.stop?.length) {
    throw Object.assign(new Error('Responses does not support stop sequences'), { code: 'UNSUPPORTED_OPTION' })
  }
  const messages = Array.isArray(options.messages) ? options.messages : []
  const persistent = settings.persistent === true && !options.purpose
  const local = persistent && settings.localClock
  const thread = promptCacheKey(options.sessionId, options.purpose, options.provider)
  const capability = modelInfo(options.model, profile, settings.modelPreset)
  const { compat, effortMapping } = capability
  const developerRole = compat.supportsDeveloperRole === false ? 'system' : 'developer'
  const lite = usesResponsesLite(settings, capability.lite)
  let previousClock: TurnClock | undefined
  const instructions = []
  let index = 0
  for (; index < messages.length; index += 1) {
    const message = messages[index]
    if (message?.role !== 'system') break
    const text = systemText(message.content)
    if (text.length > 0) instructions.push(text)
  }
  if (typeof options.system === 'string' && options.system.length > 0) instructions.unshift(options.system)

  const tools = (Array.isArray(options.tools) ? options.tools : [])
    .filter((tool) => tool && typeof tool.name === 'string' && tool.name.length > 0 && tool.deferLoading !== true)
    .map((tool) => ({
      type: 'function',
      name: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      parameters: tool.parameters ?? { type: 'object', properties: {} },
      strict: false,
    }))

  // Under Responses Lite, keep tools declared later via DSH tool-addition out of input[0]
  // and emit an incremental AdditionalTools item at that message so the prefix cache stays intact.
  const addedAt = new Map<number, Fields[]>()
  const deferredNames = new Set<string>()
  if (lite && tools.length > 0) {
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    const route = { provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source }
    let windowStart = index
    if (!options.purpose) {
      for (let i = index; i < messages.length; i++) {
        if (messages[i]?.role === 'user' && replayCheckpoint(messages[i], route)) windowStart = i + 1
      }
    }
    const lastRemoval = new Map<string, number>()
    for (let i = windowStart; i < messages.length; i++) {
      const msg = messages[i]
      if (msg?.role !== 'developer' || !Array.isArray(msg.content)) continue
      for (const block of msg.content) {
        const entry = record(block)
        if (entry.type === 'tool-removal' && typeof entry.toolName === 'string') lastRemoval.set(entry.toolName, i)
      }
    }
    for (let i = windowStart; i < messages.length; i++) {
      const msg = messages[i]
      if (msg?.role !== 'developer' || !Array.isArray(msg.content)) continue
      const batch: Fields[] = []
      for (const block of msg.content) {
        const entry = record(block)
        if (entry.type !== 'tool-addition' || typeof entry.toolName !== 'string') continue
        const tool = byName.get(entry.toolName)
        if (!tool || i <= (lastRemoval.get(entry.toolName) ?? -1) || deferredNames.has(entry.toolName)) continue
        deferredNames.add(entry.toolName)
        batch.push(tool)
      }
      if (batch.length) addedAt.set(i, batch)
    }
  }

  const items: Fields[] = []
  let windowNumber = 0
  let precedingResponseId: string | undefined
  for (; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message) continue
    const blocks: readonly Block[] = Array.isArray(message.content) ? message.content : []
    switch (message.role) {
      case 'system':
      case 'developer': {
        const added = addedAt.get(index)
        const toolsItem = added && additionalToolsItem(thread, added)
        if (toolsItem) items.push(toolsItem)
        const text = joinText(message.content)
        if (text.length > 0) items.push(messageItem(developerRole, text))
        break
      }
      case 'user': {
        const window = !options.purpose && replayCheckpoint(message, {
          provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source,
        }, userItems)
        if (window) {
          if (local) previousClock = window.clock
          windowNumber = Math.max(windowNumber, window.windowNumber)
          precedingResponseId = undefined
          for (const entry of window.output) {
            // A prepared V2 window may end in unsummarized assistant/tool steps.
            // Apply the same replay limits as for messages outside the checkpoint.
            if (!window.sameModel && entry.type === 'reasoning') continue
            if ((!persistent || !window.sameModel) && isTimingItem(entry)) continue
            if (entry.type === 'function_call' && (!lite || !window.sameModel)) {
              const { namespace: _namespace, ...call } = entry
              items.push(call)
            } else if (!window.sameModel && entry.type === 'message' && entry.role === 'assistant') {
              const { phase: _phase, ...message } = entry
              items.push(message)
            } else if (Array.isArray(entry.content) && entry.content.some(part => part?.type === 'codex_image')) {
              const content = entry.content.map((part: unknown) => {
                if (record(part).type !== 'codex_image') return part
                const resolved = options.restoredImages?.get(part)
                if (!resolved) throw Error('Codex 检查点图片尚未加载')
                return resolved
              })
              items.push({ ...entry, content })
            } else items.push(entry)
          }
          // DSH keeps the final answer outside a manual span. A verified V2 trigger already
          // included that exact answer. Preserve it in DSH, but do not send it twice.
          const tail = messages[index + 1]
          if (window.coveredAnswer && tail?.role === 'assistant' && fingerprint(tail) === window.coveredAnswer) index++
          break
        }
        const content = inputParts(blocks)
        if (content.length > 0) {
          const item = { type: 'message', role: 'user', content }
          items.push(item)
          // DSH also represents injected reminders as user messages. Send them intact,
          // but do not copy them into the next window as requests from the user.
          if (userItems && (message.source == null || record(message.source).kind === 'user')) {
            // Save immutable host references, not base64 or expiring upload IDs.
            const durable = content.flatMap<Fields>(part => {
              if (part.type === 'input_text') return [part]
              const attachment = part.type === 'input_image' && options.imageRefs?.get(part)
              return attachment ? [{ type: 'codex_image', attachment }] : []
            })
            if (durable.length) userItems.push({ ...item, content: durable })
          }
        }
        break
      }
      case 'assistant': {
        const replay = options.purpose ? [] : replayBlocks(message.source, {
          provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source,
        }, blocks)
        const response = record(record(record(message.source).replayState).response)
        const id = response.responseId
        if (local && replay.length) {
          const clock = readClock(response.codexWsClock)
          if (clock) items.push(clockMessage(clock))
          previousClock = response.stopReason === 'toolUse' ? clock : undefined
        }
        precedingResponseId = replay.length && validId(id) ? id : undefined
        for (const [i, block] of blocks.entries()) {
          if (persistent) items.push(...replayTiming(replay[i]?.codexWsBefore))
          if (block.type === 'text' && block.text) {
            items.push(assistantText(block.text, readSignature(replay[i]?.textSignature).phase))
          } else if (block.type === 'reasoning') {
            const item = reasoningItem(readSignature(replay[i]?.thinkingSignature))
            if (item) items.push(item)
          } else if (block.type === 'tool-call') {
            const namespace = lite ? nonempty(replay[i]?.codexWsNamespace) : undefined
            items.push({
              type: 'function_call', call_id: wireCallId(block.id), name: block.name,
              ...(namespace ? { namespace } : {}),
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
  const requested = options.reasoningEffort ?? profile.reasoning ?? capability.effort
  const effort = persistent ? undefined : wireEffort(requested, effortMapping)
  const disabled = effortMapping === false || (!effort && requested != null)
  const summary = disabled || persistent || effort === 'none' ? undefined : capability.summary
  const reasoning = persistent ? { experimental: { persistent: { deadline: '24h' } } }
    : disabled ? undefined : { ...(effort ? { effort } : {}), ...(summary ? { summary } : {}),
      ...(lite ? { context: 'all_turns' } : {}) }
  const openAI = /^https:\/\/api\.openai\.com(?:\/|$)/i.test(settings.baseURL ?? '')
  const cutoff = summary && openAI && compat.concurrentReasoningSummaries !== false
  const verbosity = compat.supportsVerbosity === false ? undefined : settings.verbosity || capability.verbosity
  const tier = settings.fast === 'fast' ? 'priority' : settings.fast === 'ultrafast' ? 'ultrafast' : undefined
  // A relay may explicitly offer additional tiers for its own model aliases.
  const allowTier = Array.isArray(compat.serviceTiers) ? compat.serviceTiers.includes(tier)
    : capability.effort ? capability.priority && tier === 'priority' : !openAI
  const hostedTools: Fields[] = persistent && !local ? [{ type: 'clock' }] : []
  if (items.some(item => item.role === 'user' && Array.isArray(item.content) &&
    item.content.some(part => record(part).type === 'input_video_reference'))) {
    hostedTools.push({ type: 'video_read', execution: 'server' })
  }
  const declarations: Fields[] = [...tools, ...hostedTools]
  const prefix: Fields[] = []
  if (lite) {
    const initialTools = additionalToolsItem(thread, [...tools.filter(tool => !deferredNames.has(tool.name)), ...hostedTools])
    if (initialTools) prefix.push(initialTools)
    // Top-level instructions can bypass prompt caching on Lite routes and aren't carried by previous_response_id.
    if (instructions.length > 0) {
      const text = instructions.join('\n\n')
      prefix.push({
        type: 'message',
        ...(thread ? { id: idByContent(thread, 'msg', text) } : {}),
        role: developerRole,
        content: [{ type: 'input_text', text }],
      })
    }
  } else if (instructions.length > 0) {
    prefix.push(messageItem(developerRole, instructions.join('\n\n')))
  }
  if (prefix.length > 0) items.unshift(...prefix)
  if (items.length === 0) items.push(messageItem('user', '(empty request)'))

  const cacheMode = compat.promptCacheKeyMode
  const body: CreateBody = {
    model: options.model,
    ...(tier && allowTier ? { service_tier: tier } : {}),
    store: false,
    input: items,
    tools: !lite && declarations.length > 0 ? declarations : undefined,
    tool_choice: 'auto',
    parallel_tool_calls: !lite && compat.supportsParallelToolCalls !== false,
    ...(cutoff ? { stream_options: { reasoning_summary_delivery: 'sequential_cutoff' } } : {}),
    include: ['reasoning.encrypted_content'],
    ...(thread && profile.cacheRetention !== 'none' && cacheMode !== 'disabled' ? {
      prompt_cache_key: thread,
      ...(settings.cacheTtl && settings.cacheTtl !== 'default' && !options.purpose
        ? { prompt_cache_options: { ttl: settings.cacheTtl } } : {}),
    } : {}),
    // Output controls are DSH extensions, not implicit Codex model defaults.
    ...(compat.supportsMaxOutputTokens === true && options.maxTokens !== undefined
      ? { max_output_tokens: Math.max(16, Math.floor(options.maxTokens)) } : {}),
    ...(compat.supportsTemperature === true && options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(verbosity ? { text: { verbosity } } : {}),
    ...(reasoning && Object.keys(reasoning).length ? { reasoning } : {}),
  }
  if (transport === 'sse') body.stream = true
  return { body: local ? codexClockBody(body) : body, requestId: thread ?? randomUUID(), window: windowNumber, precedingResponseId, previousClock, responsesLite: lite }
}

function messageItem(role: 'system' | 'developer' | 'user', text: string) {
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
  const imageRefs = new Map<ImagePart, ImageAttachmentRef>()
  const restoredImages = new Map<unknown, InputPart>()
  const lengths: number[] = []
  let supportsImages: boolean | undefined
  let changed = false
  const projectImage = async (ref: ImageAttachmentRef): Promise<InputPart> => {
    options.signal?.throwIfAborted()
    supportsImages ??= (await modelInfo()).inputModalities?.includes('image') ?? true
    options.signal?.throwIfAborted()
    if (!supportsImages) return { type: 'input_text', text: textOnlyImageText(ref) }
    let part = images.get(ref.attachmentId)
    if (!part) {
      const { data, mediaType } = await readImage(ref)
      const encoded = Buffer.from(data).toString('base64')
      part = { type: 'input_image', image_url: `data:${mediaType};base64,${encoded}` }
      images.set(ref.attachmentId, part)
      imageRefs.set(part, ref)
    }
    lengths.push(part.image_url.length - part.image_url.indexOf(',') - 1)
    return part
  }
  for (const message of options.messages) {
    options.signal?.throwIfAborted()
    if (!message) continue
    if (settings && !options.purpose && message.role === 'user') {
      const saved = replayCheckpoint(message, { provider: options.provider, model: options.model,
        baseURL: settings.baseURL, source: settings.source })
      for (const item of saved?.output ?? []) {
        if (!Array.isArray(item.content)) continue
        for (const part of item.content) {
          if (part?.type !== 'codex_image') continue
          if (!imageRef(part.attachment)) throw Error('Codex 检查点图片引用损坏')
          restoredImages.set(part, await projectImage(part.attachment))
          changed = true
        }
      }
    }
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
          if (message.role !== 'user' && message.role !== 'tool') {
            throw new Error(`Unsupported image in ${message.role} message`)
          }
          const image = await projectImage(ref)
          next.push(image.type === 'input_text' ? { type: 'text', text: image.text } : image)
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
  return changed ? { ...options, messages, tools, imageRefs, restoredImages, ...(videos.size ? { videos } : {}) } : options
}

function imageRef(value: unknown): value is ImageAttachmentRef {
  const ref = record(value)
  return typeof ref.attachmentId === 'string' && /^sha256:[a-f0-9]{64}$/.test(ref.attachmentId) &&
    typeof ref.mediaType === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(ref.mediaType) &&
    [ref.width, ref.height, ref.bytes].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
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
