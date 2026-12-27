import type { LlmFailure, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { abortedFinish, providerFailure, usageOf } from './failure.ts'
import { isTimingItem, messagePhase, reasoningItem, replayEnvelope, timingItem, validArguments, type ReplayRoute } from './replay.ts'
import { eventUsage, nonempty, terminalType } from './wire.ts'
import { isBoundary, steerFallback } from './steer.ts'

type Kind = 'message' | 'function_call' | 'reasoning'
interface Block {
  index: number
  text: string
  closed: boolean
}
interface Item {
  kind: Kind
  id?: string
  position?: number
  phase?: string
  parts: Map<number, Block>
  callId?: string
  name?: string
  namespace?: string
  argumentsDone?: boolean
  summary?: Map<number, string>
  signature?: string
}

function indexOf(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function partText(part: Fields) {
  const value = part.type === 'refusal' ? part.refusal : part.text
  return typeof value === 'string' ? value : undefined
}

function reasoningText(parts: unknown) {
  return Array.isArray(parts) ? parts.map(part => partText(record(part))).filter(Boolean).join('\n\n') : ''
}

/** One Responses request. Item ids and wire output indices both refer to first-seen DSH blocks. */
export class ResponseStreamMapper {
  private readonly ids = new Map<string, Item>()
  private readonly positions = new Map<number, Item>()
  private readonly items = new Set<Item>()
  private readonly replay: Fields[] = []
  private readonly timings = new Map<string | number, { position?: number; at: number; item: Fields }>()
  private failure?: LlmFailure
  private readonly route?: ReplayRoute
  private readonly secret?: string
  completed = false

  constructor(route?: ReplayRoute, secret?: string) {
    this.route = route
    this.secret = secret
  }

  get blockCount() { return this.replay.length }

  private invalid(message: string, code = 'MALFORMED_RESPONSE') {
    this.failure ??= { message, code }
  }

  private resolve(event: Fields, kind: Kind, value: Fields = {}): Item | undefined {
    const id = nonempty(value.id) ?? nonempty(event.item_id)
    const callId = kind === 'function_call' ? nonempty(value.call_id) : undefined
    const byId = id ? this.ids.get(id) : undefined
    const position = indexOf(event.output_index) ?? byId?.position
    const byIndex = position === undefined ? undefined : this.positions.get(position)
    // A few relays omit one or both correlations. Match only an unambiguous open slot.
    let item = byId ?? byIndex
    if (!item && this.items.size) {
      const compatible = [...this.items].filter(candidate => candidate.kind === kind &&
        (!candidate.callId || !callId || candidate.callId === callId) &&
        (!candidate.id || !id) && (candidate.position === undefined || position === undefined))
      if (compatible.length === 1) item = compatible[0]
      else if (compatible.length > 1) {
        this.invalid('Ambiguous Responses output item')
        return
      }
    }
    item ??= { kind, parts: new Map() }
    if (item.kind !== kind || (byId && byIndex && byId !== byIndex) ||
        (id && item.id && id !== item.id) ||
        (position !== undefined && item.position !== undefined && position !== item.position)) {
      this.invalid('Responses output item identity changed during streaming')
      return
    }
    if (id) { item.id = id; this.ids.set(id, item) }
    if (position !== undefined) { item.position = position; this.positions.set(position, item) }
    this.items.add(item)
    return item
  }

  private open(item: Item, part: number, chunks: StreamChunk[]) {
    let block = item.parts.get(part)
    if (!block) {
      const blockType = item.kind === 'message' ? 'text' : item.kind === 'function_call' ? 'tool-call' : 'reasoning'
      block = { index: this.replay.length, text: '', closed: false }
      item.parts.set(part, block)
      this.replay.push({ type: blockType })
      chunks.push({ type: 'block-start', index: block.index, blockType })
    }
    return block
  }

  private append(item: Item, block: Block, delta: unknown, chunks: StreamChunk[]) {
    if (block.closed || typeof delta !== 'string' || !delta) return
    block.text += delta
    const index = block.index
    if (item.kind === 'function_call') {
      if (item.callId) chunks.push({
        type: 'tool-call-delta', index, id: ToolCallId(item.callId),
        ...(item.name ? { name: item.name } : {}), argumentsDelta: delta,
      })
    } else {
      chunks.push({ type: item.kind === 'reasoning' ? 'reasoning-delta' : 'text-delta', index, text: delta })
    }
  }

  private closeText(item: Item, block: Block, chunks: StreamChunk[], final?: string) {
    if (block.closed) {
      if (item.kind === 'message' && final && final !== block.text) this.invalid('Conflicting final text for one Responses part')
      return
    }
    if (final && final.startsWith(block.text)) this.append(item, block, final.slice(block.text.length), chunks)
    block.text = final || block.text
    block.closed = true
    const type = item.kind === 'reasoning' ? 'reasoning' : 'text'
    chunks.push({ type: 'block-end', index: block.index, block: { type, text: block.text } })
  }

  private textEvent(event: Fields, chunks: StreamChunk[]) {
    const part = record(event.part)
    if (part.type && part.type !== 'output_text' && part.type !== 'refusal') return
    const item = this.resolve(event, 'message')
    if (!item) return
    const block = this.open(item, indexOf(event.content_index) ?? 0, chunks)
    switch (event.type) {
      case 'response.content_part.added':
        if (!block.text) this.append(item, block, partText(part), chunks)
        break
      case 'response.output_text.delta':
      case 'response.refusal.delta':
        this.append(item, block, event.delta, chunks)
        break
      default:
        this.closeText(item, block, chunks, partText(part) ?? nonempty(event.refusal) ?? partText(event))
    }
  }

  private reasoningEvent(event: Fields, chunks: StreamChunk[]) {
    const item = this.resolve(event, 'reasoning')
    if (!item) return
    const block = this.open(item, 0, chunks)
    if (block.closed) return
    const summary = String(event.type).startsWith('response.reasoning_summary')
    if (!summary && item.summary) return
    const delta = typeof event.delta === 'string' ? event.delta : undefined
    const text = partText(record(event.part)) ?? partText(event)
    if (summary) {
      const parts = item.summary ??= new Map()
      const index = indexOf(event.summary_index) ?? 0
      const previous = parts.get(index) ?? ''
      const current = delta !== undefined ? previous + delta : text || previous
      if (current && current !== previous) {
        const separator = !previous && parts.size ? '\n\n' : ''
        if (delta !== undefined) this.append(item, block, separator + delta, chunks)
        else if (current.startsWith(previous)) this.append(item, block, separator + current.slice(previous.length), chunks)
        parts.set(index, current)
      }
    } else if (delta !== undefined) {
      this.append(item, block, delta, chunks)
    } else if (text && text.startsWith(block.text)) {
      this.append(item, block, text.slice(block.text.length), chunks)
    }
  }

  private toolEvent(item: Item, data: Fields, chunks: StreamChunk[], done: boolean) {
    const id = nonempty(data.call_id)
    const name = nonempty(data.name)
    const namespace = nonempty(data.namespace)
    if ((id && item.callId && item.callId !== id) || (name && item.name && name !== item.name)) {
      this.invalid('Responses function identity changed during streaming')
    }
    item.callId ??= id
    item.name ??= name
    item.namespace ??= namespace
    const block = this.open(item, 0, chunks)
    if (done) {
      if (typeof data.arguments === 'string' && data.arguments.length) {
        if (item.argumentsDone && data.arguments !== block.text) this.invalid('Conflicting final function arguments')
        if (data.arguments.startsWith(block.text)) this.append(item, block, data.arguments.slice(block.text.length), chunks)
        block.text = data.arguments
        item.argumentsDone = true
      }
      if (data.status != null && data.status !== 'completed') this.invalid('Unfinished Responses function call')
    } else if (!item.argumentsDone) {
      this.append(item, block, data.delta ?? data.arguments, chunks)
    }
  }

  // Keep the DSH block count unchanged. Anchor hosted events to the next real block
  // (or behind the last one), even when the terminal snapshot arrives after text deltas.
  private attachTimings() {
    if (!this.timings.size || !this.replay.length) return
    const ordered = [...this.positions].sort(([a], [b]) => a - b)
    let cursor = 0
    for (const { position, at, item } of [...this.timings.values()].sort((a, b) => (a.position ?? a.at) - (b.position ?? b.at))) {
      let index = at
      if (position !== undefined) {
        while (cursor < ordered.length && (ordered[cursor][0] < position || !ordered[cursor][1].parts.size)) cursor++
        index = cursor === ordered.length ? this.replay.length : Math.min(...Array.from(ordered[cursor][1].parts.values(), b => b.index))
      }
      const meta = this.replay[Math.min(index, this.replay.length - 1)]
      const key = index < this.replay.length ? 'codexWsBefore' : 'codexWsAfter'
      const items = meta[key]
      if (Array.isArray(items)) items.push(item)
      else meta[key] = [item]
    }
  }

  private outputItem(event: Fields, value: unknown, done: boolean, chunks: StreamChunk[]) {
    const data = record(value)
    const kind = data.type
    if (this.route?.persistent && isTimingItem(data)) {
      if (!done) return
      const item = timingItem(data)
      if (!item) return this.invalid('Malformed Persistent timing item')
      const position = indexOf(event.output_index)
      const key = nonempty(data.id) ?? position ?? `event-${this.timings.size}`
      this.timings.set(key, { position, at: this.replay.length, item })
      return
    }
    if (kind !== 'reasoning' && kind !== 'message' && kind !== 'function_call') {
      if (kind === 'custom_tool_call') this.invalid('Received a custom tool without a DSH function schema')
      return
    }
    const item = this.resolve(event, kind, data)
    if (!item) return
    if (kind === 'function_call') {
      this.toolEvent(item, data, chunks, done)
    } else if (kind === 'reasoning') {
      const block = this.open(item, 0, chunks)
      const signature = reasoningItem(data)
      if (signature) item.signature = JSON.stringify(signature)
      if (done) this.closeText(item, block, chunks, reasoningText(data.summary) || reasoningText(data.content) ||
        (item.summary && [...item.summary.values()].join('\n\n')))
    } else {
      if (data.role !== undefined && data.role !== 'assistant') this.invalid('Unexpected Responses output role')
      item.phase = messagePhase(data.phase) ?? item.phase
      if (Array.isArray(data.content)) {
        for (const [index, part] of data.content.entries()) {
          if (!isRecord(part) || (part.type !== 'output_text' && part.type !== 'refusal')) continue
          const block = this.open(item, index, chunks)
          if (done) this.closeText(item, block, chunks, partText(part))
          else if (!block.text) this.append(item, block, partText(part), chunks)
        }
      }
      if (done) for (const block of item.parts.values()) this.closeText(item, block, chunks)
    }
  }

  private finish(event: Fields, terminal: NonNullable<ReturnType<typeof terminalType>>, chunks: StreamChunk[]) {
    this.completed = true
    const response = record(event.response)
    const fallback = steerFallback(event)
    if (terminal === 'completed' && (!isRecord(event.response) ||
        (response.output !== undefined && !Array.isArray(response.output)))) {
      this.invalid('Invalid Responses completion snapshot')
    }
    if (terminal === 'completed' || terminal === 'incomplete') {
      if (Array.isArray(response.output)) {
        for (const [output_index, item] of response.output.entries()) this.outputItem({ output_index }, item, true, chunks)
      }
    }
    // Only a successful terminal event can authorize completed tool blocks.
    const calls: StreamChunk[] = []
    const ids = new Set<string>()
    for (const item of this.items) {
      for (const [part, block] of item.parts) {
        const metadata = this.replay[block.index]
        if (item.kind !== 'function_call') {
          this.closeText(item, block, chunks)
          if (item.signature) metadata.thinkingSignature = item.signature
          if (item.phase) {
            const id = item.id ?? 'msg_dsh_' + block.index
            metadata.textSignature = JSON.stringify({ v: 1, id: part ? id + '_' + part : id, phase: item.phase })
          }
          continue
        }
        if (fallback) this.invalid('Unexpected function call in steering predecessor')
        if (terminal !== 'completed' || fallback) continue
        if (!item.callId || !item.name || ids.has(item.callId)) {
          this.invalid('Missing, duplicate or incomplete Responses function call')
        } else if (!item.argumentsDone || !validArguments(block.text)) {
          this.invalid('Completed function arguments must be a JSON object', 'INVALID_TOOL_ARGUMENTS')
        } else {
          ids.add(item.callId)
          if (item.namespace) metadata.codexWsNamespace = item.namespace
          calls.push({ type: 'block-end', index: block.index, block: {
            type: 'tool-call', id: ToolCallId(item.callId), name: item.name, arguments: block.text,
          } })
        }
      }
    }
    const reason = record(response.incomplete_details).reason
    const usage = usageOf(eventUsage(event))
    if (isBoundary(event) && !this.failure && !calls.length) {
      // Keep replay/block indices contiguous for DSH. The new Responses stream
      // starts output indices and item IDs over from zero.
      this.attachTimings()
      this.ids.clear(); this.positions.clear(); this.timings.clear(); this.items.clear()
      this.completed = false
      return
    }
    if (terminal === 'completed' && !this.failure) chunks.push(...calls)
    if (usage) chunks.push({ type: 'usage', usage })
    if (terminal === 'cancelled' || (terminal === 'incomplete' && reason === 'interrupted')) {
      chunks.push(abortedFinish('response cancelled by provider'))
    } else if (terminal === 'failed') {
      chunks.push({ type: 'finish', reason: { kind: 'error', failure: providerFailure(event, this.secret) } })
    } else if (terminal === 'incomplete' && reason === 'max_output_tokens') {
      chunks.push({ type: 'finish', reason: { kind: 'max-tokens' } })
    } else if (terminal === 'incomplete' && reason === 'reasoning_deadline_exceeded') {
      chunks.push({ type: 'finish', reason: { kind: 'error', failure: {
        code: 'REASONING_DEADLINE_EXCEEDED', message: 'Persistent 推理已到达本轮时限（reasoning_deadline_exceeded）',
      } } })
    } else if (terminal === 'incomplete' && !fallback) {
      const failure = providerFailure({ type: 'error', code: reason, message: 'response incomplete: ' + (nonempty(reason) ?? 'unknown') }, this.secret)
      chunks.push({ type: 'finish', reason: { kind: 'error', failure } })
    } else if (this.failure) {
      chunks.push({ type: 'finish', reason: { kind: 'error', failure: this.failure } })
    } else {
      const hasCalls = calls.length > 0
      this.attachTimings()
      chunks.push({
        type: 'finish', reason: hasCalls ? { kind: 'tool-calls' } : { kind: 'stop' },
        ...(this.route ? { replayState: replayEnvelope(this.route, this.replay, response.id, hasCalls) } : {}),
      })
    }
  }

  handleEvent(event: unknown): StreamChunk[] {
    if (this.completed || !isRecord(event)) return []
    const chunks: StreamChunk[] = []
    const terminal = isBoundary(event) ? 'completed' : terminalType(event)
    if (terminal) {
      this.finish(event, terminal, chunks)
      return chunks
    }
    switch (event.type) {
      case 'response.output_item.added':
      case 'response.output_item.done':
        this.outputItem(event, event.item, event.type === 'response.output_item.done', chunks)
        break
      case 'response.content_part.added':
      case 'response.content_part.done':
      case 'response.output_text.delta':
      case 'response.output_text.done':
      case 'response.refusal.delta':
      case 'response.refusal.done':
        this.textEvent(event, chunks)
        break
      case 'response.reasoning_summary_part.added':
      case 'response.reasoning_summary_part.done':
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_summary_text.done':
      case 'response.reasoning_text.delta':
      case 'response.reasoning_text.done':
        this.reasoningEvent(event, chunks)
        break
      case 'response.function_call_arguments.delta':
      case 'response.function_call_arguments.done': {
        const item = this.resolve(event, 'function_call')
        if (item) this.toolEvent(item, event, chunks, event.type === 'response.function_call_arguments.done')
        break
      }
    }
    return chunks
  }
}
