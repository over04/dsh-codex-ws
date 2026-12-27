import { isRecord, record, type ResponseTiming } from '../shared/contracts.ts'
import { nonempty, type ResponseEvent } from './wire.ts'

const calls = new Set(['local_shell_call', 'function_call', 'custom_tool_call', 'tool_search_call',
  'web_search_call', 'image_generation_call', 'compaction', 'context_compaction'])
const deltas = new Set(['response.output_text.delta', 'response.reasoning_text.delta',
  'response.reasoning_summary_text.delta', 'response.reasoning_summary_text.done'])

function startsOutput(event: ResponseEvent) {
  if (deltas.has(event.type)) return !!nonempty(event.delta ?? event.text)
  if (event.type !== 'response.output_item.added' && event.type !== 'response.output_item.done') return false
  const item = record(event.item)
  if (calls.has(String(item.type))) return true
  if (item.type !== 'reasoning' && !(item.type === 'message' && item.role === 'assistant')) return false
  return [item.content, item.summary].some(parts => Array.isArray(parts) && parts.some(part => nonempty(record(part).text)))
}

export function buffering(event: ResponseEvent) {
  const metadata = event.type === 'response.metadata' ? record(event.metadata) : {}
  if (isRecord(event.safety_buffering) || metadata.type === 'safety_buffering') return true
  if (metadata.type === 'safety_buffering_released') return false
}

// Track one response attempt, not a mixture of retries, steers or earlier steps.
// Engine times are trustworthy only for a unique matching one-call critical path.
export class ResponseTimer {
  private readonly start = performance.now()
  private first?: number
  private created = 0
  private reports = 0
  private engine?: { id: string; generationMs: number; engineFirstMs: number }
  observe(event: ResponseEvent) {
    if (this.first === undefined && startsOutput(event)) this.first = performance.now() - this.start
    if (event.type === 'response.created') this.created++
    if (event.type !== 'responsesapi.websocket_timing') return
    const metrics = record(event.timing_metrics), path = record(metrics.critical_path)
    const id = nonempty(metrics.response_id)
    const total = path.engine_iapi_total_ms, generation = path.sampling_and_stream_total_ms
    if (!id || path.scope !== 'response' || path.num_engine_calls !== 1 ||
        typeof total !== 'number' || !Number.isFinite(total) || typeof generation !== 'number' ||
        !Number.isFinite(generation) || generation < 0 || generation > total) return
    this.reports++
    this.engine = { id, generationMs: generation, engineFirstMs: total - generation }
  }
  finish(id?: string, outputTokens?: number): ResponseTiming {
    const result: ResponseTiming = { elapsedMs: performance.now() - this.start }
    // Replay is checked for a lossless JSON round trip by the host.
    if (this.first !== undefined) result.firstMs = this.first
    if (outputTokens !== undefined) result.outputTokens = outputTokens
    if (this.engine && this.created === 1 && this.reports === 1 && id === this.engine.id) {
      result.generationMs = this.engine.generationMs
      result.engineFirstMs = this.engine.engineFirstMs
    }
    return result
  }
}
