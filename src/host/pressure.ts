import type { Message } from '@deepseek-ai/dsh-llm'
import { checkpointData } from '../features/checkpoint.ts'
import { hiddenTokens, textTokens } from '../features/retention.ts'
import { isRecord, record } from '../shared/contracts.ts'
import type { Session } from './compaction.ts'

export interface Price {
  totalTokens: number
  surfaceTokens?: number
  baseline?: { kind: string; tokens?: number }
  nodes?: readonly { seq: number; tokens: number }[]
}

export interface StepInput { id?: string; provider?: string; step: number; messages: readonly Message[] }

function pendingTokens(messages: readonly Message[]) {
  let tokens = 0
  for (const message of messages) {
    if (message.role !== 'user' || (message.source && message.source.kind !== 'user')) continue
    for (const block of message.content) if (block.type === 'text') tokens += textTokens(block.text)
  }
  return tokens
}

// Only count checkpoint costs hidden from the text meter until a later provider usage anchors them.
function checkpointCost(message: Message | null | undefined) {
  const output = message && checkpointData(message)?.output
  return Array.isArray(output) && output.every(isRecord) ? hiddenTokens(output) : 0
}

// undefined delegates to an unfamiliar host; null is an intentional no-op. The host still
// owns locking, tool-pair validation, atomic replacement, cancellation and durable replay.
export function pressureRange(session: Session, price: Price, capacity: number, overflow: boolean,
  step?: StepInput, targetCapacity = capacity, thresholdPercent = 90) {
  const nodes = session.surface?.nodes, prices = price.nodes
  if (!nodes || !prices || prices.length !== nodes.length || !Number.isSafeInteger(capacity) || capacity <= 0) return
  if (!nodes.length) return null
  const first = session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
  let end = -1, selected = 0, running = 0, hidden = 0, unanchored = 0
  let lastAssistant: Message | undefined
  const open = new Set<string>()
  for (let i = first; i < nodes.length; i++) {
    const event = session.eventAt(nodes[i])
    if (!event || prices[i].seq !== nodes[i]) return
    running += prices[i].tokens
    if (event.type === 'user/message') {
      const cost = checkpointCost(session.deriveEventMessage?.(event))
      hidden += cost
      unanchored += cost
      continue
    }
    const message = event.data.message
    if (event.type === 'assistant/message') {
      if (message?.role !== 'assistant' || open.size) return null
      lastAssistant = message
      unanchored = 0
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        if (open.has(block.id)) return null
        open.add(block.id)
      }
    } else if (event.type === 'tool/result') {
      if (message?.role !== 'tool' || !open.delete(message.toolCallId)) return null
    } else continue
    if (!open.size) {
      end = i
      selected = running + hidden
    }
  }
  if (end < first || open.size) return null
  const anchored = price.baseline?.kind === 'usage'
  let measured = price.totalTokens
  // All completed segments are billed; only the final segment sizes the live window.
  if (anchored && lastAssistant?.role === 'assistant') {
    const source = record(lastAssistant.source), response = record(record(source.replayState).response)
    const { total, priorTokens } = record(response.codexWsSegmentUsage ?? response.codexWsSteerUsage)
    if ((response.codexWsSteered === true || response.codexWsFollowUp === true) &&
        total === price.baseline?.tokens && typeof total === 'number' &&
        typeof priorTokens === 'number' && Number.isSafeInteger(priorTokens) && priorTokens > 0 && priorTokens < total &&
        source.provider === session.requestHeader()?.config.provider) {
      measured = Math.max(price.surfaceTokens ?? 0, measured - priorTokens)
    }
  }
  const current = measured + (anchored ? unanchored : hidden)
  const pending = step?.step === 1 ? pendingTokens(step.messages) : 0
  if (!overflow && current + pending < Math.floor(targetCapacity * thresholdPercent / 100)) return null
  // Claimed input is not part of the old window. Only a completed tool suffix is trimmable.
  const omitted = running + hidden - selected
  const toolTail = session.eventAt(nodes[end])?.type === 'tool/result'
  const excess = Math.max(0, current - omitted - Math.floor(capacity * 95 / 100))
  return { start: nodes[first], end: nodes[end], plan: {
    phase: targetCapacity < capacity ? 'model_downshift' as const
      : step?.step === 1 || (!step && !toolTail) ? 'pre_turn' as const : 'mid_turn' as const,
    selectionTokens: selected, excessTokens: toolTail ? excess : 0,
  } }
}

// A manual DSH region excludes its protected system head and the final retained group.
export function manualSelectionTokens(session: Session, messages: readonly Message[], price?: Price) {
  const nodes = session.surface?.nodes, prices = price?.nodes
  const history = session.deriveMessages?.()
  if (!nodes || !prices || !history || nodes.length !== prices.length || nodes.length !== history.length ||
      !messages.every((message, index) => message === history[index])) return
  const first = session.eventAt(nodes[0])?.type === 'system/message' ? 1 : 0
  return prices.slice(first, messages.length).reduce((sum, node, i) => sum + node.tokens + checkpointCost(messages[first + i]), 0)
}
