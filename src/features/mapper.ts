import type { LlmFailure, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { isRecord, record, type Fields } from '../shared/contracts.ts'
import { abortedFinish, providerFailure, usageOf } from './failure.ts'
import { isTimingItem, messagePhase, reasoningItem, replayEnvelope, timingItem, validArguments, type ReplayRoute } from './replay.ts'
import { eventUsage, failureStatus, nonempty, terminalType, type ResponseEvent } from './wire.ts'
import { failedSteerPredecessor, isBoundary, steerFallback } from './steer.ts'

type Kind = 'message' | 'function_call' | 'reasoning'
interface Block {
  index: number
  text: string
  closed: boolean
  section?: number
}
interface Item {
  kind: Kind
  done?: boolean
  id?: string
  position?: number
  phase?: string
  parts: Map<number, Block>
  callId?: string
  name?: string
  namespace?: string
  arguments?: string
  delivered?: Set<number>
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

function interrupted(event: Fields) {
  return (event.type === 'response.incomplete' || isBoundary(event)) &&
    record(record(event.response).incomplete_details).reason === 'interrupted'
}

/** The mapper also checks streamed calls, which may be missing from the terminal snapshot. */
export function shouldFollowUp(event: ResponseEvent): boolean {
  const response = record(event.response)
  if (isBoundary(event) || steerFallback(event) || failedSteerPredecessor(event) || !nonempty(response.id) ||
      event.error != null || response.error != null || failureStatus(event)) return false
  const resume = interrupted(event)
  if (resume ? response.status != null && response.status !== 'incomplete' :
      event.type !== 'response.completed' || terminalType(event) !== 'completed' || response.end_turn !== false) return false
  return response.output === undefined || (Array.isArray(response.output) && response.output.every(item =>
    isRecord(item) && nonempty(item.type) &&
    (item.type !== 'function_call' && item.type !== 'custom_tool_call' || resume && item.status === 'incomplete')))
}

/** One Responses request. Item ids and wire output indices both refer to first-seen DSH blocks. */
export class ResponseStreamMapper {
  private readonly ids = new Map<string, Item>()
  private readonly positions = new Map<number, Item>()
  private readonly items = new Set<Item>()
  private active?: Item
  private readonly pendingTools = new Set<Item>()
  private readonly replay: Fields[] = []
  private readonly timings = new Map<string | number, { position?: number; at: number; item: Fields }>()
  private failure?: LlmFailure
  private readonly route?: ReplayRoute
  private readonly secret?: string
  private readonly sequentialCutoff: boolean
  completed = false

  constructor(route?: ReplayRoute, secret?: string, sequentialCutoff = false) {
    this.route = route
    this.secret = secret
    this.sequentialCutoff = sequentialCutoff
  }

  get blockCount() { return this.replay.length }
  get hasPendingTool() { return this.pendingTools.size > 0 }

  shouldFollowUp(event: ResponseEvent): boolean {
    if (this.completed || this.failure || !shouldFollowUp(event)) return false
    for (const item of this.items) {
      if (item.kind === 'function_call' && (item.done || !interrupted(event))) return false
    }
    return true
  }

  private invalid(message: string, code = 'MALFORMED_RESPONSE') {
    this.failure ??= { message, code }
  }

  private resolve(event: Fields, kind: Kind, value: Fields = {}): Item | undefined {
    const id = nonempty(value.id) ?? nonempty(event.item_id)
    const callId = kind === 'function_call' ? nonempty(value.call_id) : undefined
    const byId = id ? this.ids.get(id) : undefined
    const position = indexOf(event.output_index) ?? byId?.position
    const byIndex = position === undefined ? undefined : this.positions.get(position)
    const added = event.type === 'response.output_item.added'
    const snapshot = event.type === undefined
    const matches = (candidate: Item) => candidate.kind === kind &&
      (!candidate.callId || !callId || candidate.callId === callId) &&
      (!candidate.id || !id || candidate.id === id) &&
      (candidate.position === undefined || position === undefined || candidate.position === position)
    let item = byId ?? byIndex
    if (!item && !added) {
      // An unnumbered delta belongs to the current item, never to an earlier closed one.
      // A terminal array numbers anonymous items in their original declaration order.
      if (snapshot) item = [...this.items].find(matches)
      else if (this.active && matches(this.active)) item = this.active
      else if (id || callId || position !== undefined) {
        const open = [...this.items].filter(candidate => !candidate.done && matches(candidate))
        if (open.length === 1) item = open[0]
        else if (open.length > 1) {
          this.invalid('Ambiguous Responses output item')
          return
        }
      } else if (this.items.size && event.type !== 'response.output_item.done') return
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
    if (!snapshot && !item.done && (added || !this.active)) this.active = item
    return item
  }

  private open(item: Item, part: number, chunks: StreamChunk[]) {
    let block = item.parts.get(part)
    if (!block) {
      // A host block-start survives until assembly. Reserve only verified calls, in
      // declaration order, ahead of any subsequent visible output.
      if (item.kind !== 'function_call') for (const call of this.pendingTools) {
        if (call.arguments) this.open(call, 0, chunks)
      }
      else this.pendingTools.delete(item)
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
    chunks.push({ type: item.kind === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: block.index, text: delta })
  }

  private closeText(item: Item, block: Block, chunks: StreamChunk[], final?: string, emitSuffix = true) {
    if (block.closed) {
      if (item.kind === 'message' && final && final !== block.text) this.invalid('Conflicting final text for one Responses part')
      return
    }
    if (emitSuffix && final && final.startsWith(block.text)) this.append(item, block, final.slice(block.text.length), chunks)
    block.text = final || block.text
    block.closed = true
    const type = item.kind === 'reasoning' ? 'reasoning' : 'text'
    chunks.push({ type: 'block-end', index: block.index, block: { type, text: block.text } })
  }

  private textEvent(event: Fields, chunks: StreamChunk[]) {
    const part = record(event.part)
    if (part.type && part.type !== 'output_text' && part.type !== 'refusal') return
    const item = this.resolve(event, 'message')
    if (!item || item.done) return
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
    const raw = event.type === 'response.reasoning_text.delta'
    const done = event.type === 'response.reasoning_summary_text.done'
    const section = indexOf(raw ? event.content_index : event.summary_index)
    if (section === undefined || (!raw && done !== this.sequentialCutoff)) return
    if (done && (!this.active?.id || event.item_id !== this.active.id || this.active.kind !== 'reasoning')) return
    const separator = event.type === 'response.reasoning_summary_part.added'
    const text = done ? event.text : event.delta
    if (!separator && (typeof text !== 'string' || !text)) return
    const item = this.resolve(event, 'reasoning')
    if (!item || item.done) return
    if (done) {
      const delivered = item.delivered ??= new Set()
      if (delivered.has(section)) return
      delivered.add(section)
    }
    // DSH has one reasoning block type. Keep summary and raw content in distinct
    // blocks so neither stream can suppress, append to, or replace the other.
    const channel = raw ? 1 : 0
    if (separator && !item.parts.has(channel)) return
    const block = this.open(item, channel, chunks)
    if (block.text && section !== block.section) this.append(item, block, '\n\n', chunks)
    block.section = section
    if (!separator) this.append(item, block, text, chunks)
  }

  private toolEvent(item: Item, data: Fields, done: boolean, snapshot: boolean) {
    const id = nonempty(data.call_id)
    const name = nonempty(data.name)
    const namespace = nonempty(data.namespace)
    if ((id && item.callId && item.callId !== id) || (name && item.name && name !== item.name) ||
        (namespace && item.namespace && namespace !== item.namespace)) {
      return this.invalid('Responses function identity changed during streaming')
    }
    if (item.arguments && data.arguments != null && data.arguments !== item.arguments) {
      return this.invalid('Conflicting final function arguments')
    }
    if (done && data.status != null && data.status !== 'completed') {
      return this.invalid('Unfinished Responses function call')
    }
    // Neither argument events nor a terminal snapshot authorize dispatch. The
    // output_item.done must itself supply the complete identity and JSON object.
    if (snapshot || item.done) return
    this.pendingTools.add(item)
    item.callId ??= id
    item.name ??= name
    item.namespace ??= namespace
    if (!done) return
    if (!id || !name) return this.invalid('Missing Responses function identity')
    if (typeof data.arguments !== 'string' || !validArguments(data.arguments)) {
      return this.invalid('Completed function arguments must be a JSON object', 'INVALID_TOOL_ARGUMENTS')
    }
    item.arguments = data.arguments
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
    const snapshot = event.type === undefined
    if (!done) this.active = undefined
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
      this.toolEvent(item, data, done, snapshot)
    } else if (kind === 'reasoning') {
      const signature = reasoningItem(data)
      if (signature) item.signature = JSON.stringify(signature)
      if (done && !item.done) {
        const summary = reasoningText(data.summary)
        const raw = reasoningText(data.content)
        if (summary || item.parts.has(0)) {
          this.closeText(item, this.open(item, 0, chunks), chunks, summary, !this.sequentialCutoff || snapshot)
        }
        if (item.parts.has(1) || (raw && !item.parts.size)) this.closeText(item, this.open(item, 1, chunks), chunks, raw)
        if (!item.parts.size) this.closeText(item, this.open(item, 0, chunks), chunks)
      }
    } else {
      if (data.role !== undefined && data.role !== 'assistant') this.invalid('Unexpected Responses output role')
      item.phase = messagePhase(data.phase) ?? item.phase
      if (item.done) return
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
    if (done && !snapshot) {
      item.done = true
      if (this.active === item) this.active = undefined
    }
  }

  private finish(event: Fields, terminal: NonNullable<ReturnType<typeof terminalType>>, chunks: StreamChunk[]) {
    this.completed = true
    const response = record(event.response)
    const fallback = steerFallback(event)
    const resume = interrupted(event)
    const boundary = isBoundary(event)
    if ((terminal === 'completed' || resume) && (!isRecord(event.response) || event.error != null || response.error != null ||
        failureStatus(event) || (resume && response.status != null && response.status !== 'incomplete') ||
        (response.output !== undefined && !Array.isArray(response.output)))) {
      this.invalid('Invalid Responses completion snapshot')
    }
    if ((terminal === 'completed' || terminal === 'incomplete') && Array.isArray(response.output)) {
      for (const [output_index, value] of response.output.entries()) {
        const item = record(value)
        if (resume && item.status === 'incomplete' && (item.type === 'function_call' || item.type === 'custom_tool_call')) continue
        this.outputItem({ output_index }, item, true, chunks)
      }
    }
    // An interruption preserves completed calls, not a partial function being generated.
    const calls: StreamChunk[] = []
    const ids = new Set<string>()
    for (const item of this.items) {
      if (item.kind === 'function_call') {
        if (resume && !item.done) continue
        if (fallback || boundary) this.invalid('Unexpected function call in steering predecessor')
        if (terminal !== 'completed' && !resume || fallback || boundary || this.failure) continue
        if (!item.done || !item.arguments || !item.callId || !item.name || ids.has(item.callId)) {
          this.invalid('Missing, duplicate or incomplete Responses function call')
          continue
        }
        ids.add(item.callId)
        const { index } = this.open(item, 0, chunks)
        if (item.namespace) this.replay[index].codexWsNamespace = item.namespace
        calls.push({ type: 'block-end', index, block: {
          type: 'tool-call', id: ToolCallId(item.callId), name: item.name, arguments: item.arguments,
        } })
        continue
      }
      for (const [part, block] of item.parts) {
        const metadata = this.replay[block.index]
        this.closeText(item, block, chunks)
        if (item.signature && block === item.parts.values().next().value) metadata.thinkingSignature = item.signature
        if (item.phase) {
          const id = item.id ?? 'msg_dsh_' + block.index
          metadata.textSignature = JSON.stringify({ v: 1, id: part ? id + '_' + part : id, phase: item.phase })
        }
      }
    }
    const reason = record(response.incomplete_details).reason
    const usage = usageOf(eventUsage(event))
    if (boundary && !this.failure) {
      // Keep replay/block indices contiguous for DSH. The new Responses stream
      // starts output indices and item IDs over from zero.
      this.attachTimings()
      this.ids.clear(); this.positions.clear(); this.timings.clear(); this.items.clear(); this.pendingTools.clear()
      this.active = undefined
      this.completed = false
      return
    }
    if (!this.failure) chunks.push(...calls)
    if (usage) chunks.push({ type: 'usage', usage })
    if (terminal === 'cancelled' || (resume && !calls.length && !this.failure)) {
      chunks.push(abortedFinish('response cancelled by provider'))
    } else if (terminal === 'failed') {
      chunks.push({ type: 'finish', reason: { kind: 'error', failure: providerFailure(event, this.secret) } })
    } else if (terminal === 'incomplete' && reason === 'max_output_tokens') {
      chunks.push({ type: 'finish', reason: { kind: 'max-tokens' } })
    } else if (terminal === 'incomplete' && reason === 'reasoning_deadline_exceeded') {
      chunks.push({ type: 'finish', reason: { kind: 'error', failure: {
        code: 'REASONING_DEADLINE_EXCEEDED', message: 'Persistent 推理已到达本轮时限（reasoning_deadline_exceeded）',
      } } })
    } else if (terminal === 'incomplete' && !fallback && !resume) {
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
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_summary_text.done':
      case 'response.reasoning_text.delta':
        this.reasoningEvent(event, chunks)
        break
    }
    return chunks
  }
}
