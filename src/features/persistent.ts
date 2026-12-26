import { record } from '../shared/contracts.ts'
import type { Settings } from '../host/config.ts'
import { hasAdditionalToolType } from './lite.ts'
import { isTimingItem } from './replay.ts'
import type { CreateBody } from './wire.ts'

// A gateway can speak Codex rather than the public Responses clock protocol.
// Only negotiate after a definite rejection, before any output or metering.
export class ClockRejected extends Error {}
export function clockRejected(body: CreateBody, message: unknown, status?: number) {
  return (!status || status === 400 || status === 422) && typeof message === 'string' &&
    /\b(?:unsupported|unknown|unrecognized) tool type\s*:?\s*['"`]?clock\b/i.test(message) &&
    ((Array.isArray(body.tools) && body.tools.some(tool => record(tool).type === 'clock')) || hasAdditionalToolType(body, 'clock'))
}

export function useLocalClock(settings: Settings, error: unknown) {
  if (!(error instanceof ClockRejected) || !settings.persistent || settings.localClock) throw error
  settings.rememberLocalClock?.()
  return { ...settings, localClock: true }
}

const day = 86_400_000
export interface TurnClock { now: number; deadline: number; turn?: string }
export function readClock(value: unknown): TurnClock | undefined {
  const { now, deadline, turn } = record(value)
  if (typeof now === 'number' && typeof deadline === 'number' && Number.isSafeInteger(now) &&
      Number.isSafeInteger(deadline) && now > 0 && now <= deadline && deadline <= Math.min(now + day, 8.64e15)) {
    return { now, deadline, ...(typeof turn === 'string' ? { turn } : {}) }
  }
}

const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
// Regenerate only our own text from checked timestamps, never replay free-form instructions.
export function clockMessage(clock: TurnClock) {
  const text = `<persistent_mode>Work through the requested task thoroughly and verify the result before finishing. ` +
    `The deadline for this turn is ${utc(clock.deadline)}.</persistent_mode>\n` +
    `<current_time_reminder>It is ${utc(clock.now)}.</current_time_reminder>`
  return { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }
}

export function sampleClock(body: CreateBody, previous?: TurnClock, turn?: string): TurnClock {
  const now = Date.now()
  const deadline = previous && previous.turn === turn ? previous.deadline : now + day
  if (now >= deadline) throw Object.assign(Error('Persistent 推理已到达本轮时限'), { code: 'REASONING_DEADLINE_EXCEEDED' })
  const clock = { now, deadline, ...(turn ? { turn } : {}) }
  body.input.push(clockMessage(clock))
  return clock
}

export function codexClockBody(body: CreateBody): CreateBody {
  const tools = Array.isArray(body.tools) ? body.tools.filter(tool => record(tool).type !== 'clock') : []
  const input = body.input.flatMap(item => {
    if (isTimingItem(item)) return []
    if (item.type === 'additional_tools' && Array.isArray(item.tools)) {
      const next = item.tools.filter(tool => record(tool).type !== 'clock')
      return next.length ? [{ ...item, tools: next }] : []
    }
    return [item]
  })
  const hasTools = tools.length > 0 || input.some(item => item.type === 'additional_tools')
  return { ...body, input, reasoning: { effort: 'disabled' },
    tools: tools.length ? tools : undefined, tool_choice: hasTools ? body.tool_choice : undefined }
}
