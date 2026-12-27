import type { ContentBlock, GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Settings } from '../host/config.ts'
import { isVideoRead, record, type ActiveTransport, type Fields, type RecoveryListener, type TimingListener, type Transport, type VideoRead } from '../shared/contracts.ts'
import { buffering, ResponseTimer } from './timing.ts'
import { answerBinding, completedSegment, projectCompletedOutput } from './continuation.ts'
import { guardReplay, mergeUsage, safeMessage, usageOf } from './failure.ts'
import { eventUsage, hasResponseWork, nonempty, terminalType, type ResponseEvent } from './wire.ts'
import { ResponseStreamMapper, buildCreateBody, projectOptions, abortedFinish, errorFinish, type Projection } from './responses.ts'
import { runTransport, TransportError, type RequestPath, type ReadyRoute } from './transport.ts'
import { turnKey } from './routing.ts'
import { sampleClock, useLocalClock, type TurnClock } from './persistent.ts'
import { LiteRejected, useStandardResponses } from './lite.ts'
import { failedSteerPredecessor, isBoundary, followUpBoundary, steerFallback, type Steering } from './steer.ts'
import { RetryBudget } from './recovery.ts'

// AgentLoop reassembles published partial attempts with the original turn signal.
// Retain only the consumed budget, never messages, across that single handoff.
const handoffs = new WeakMap<AbortSignal, { key: string; budget: RetryBudget }>()

// Steers and model follow-ups can complete multiple billable responses in one step.
function combined(a?: TokenUsage, b?: TokenUsage): TokenUsage | undefined {
  if (!a || !b) return a ?? b
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
    ...(a.totalTokens != null && b.totalTokens != null ? { totalTokens: a.totalTokens + b.totalTokens } : {}),
    ...(a.cacheReadTokens != null || b.cacheReadTokens != null ? { cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) } : {}),
    ...(a.cacheWriteTokens || b.cacheWriteTokens ? { cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0) } : {}),
    ...(a.reasoningTokens || b.reasoningTokens ? { reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0) } : {}),
  }
}

// Some host services (notably credential resolution) have no signal parameter.
export async function whileActive<T>(pending: Promise<T>, signal?: AbortSignal) {
  if (!signal) return pending
  let abort: (() => void) | undefined
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([pending, cancelled]) }
  finally { if (abort) signal.removeEventListener('abort', abort) }
}

export async function* interceptedStream(
  options: GenerateOptions,
  resolveRuntime: () => Promise<{ settings: Settings; transport: Transport }>,
  projection: Projection,
  onTransport?: ((transport: ActiveTransport, path: RequestPath) => void) & { recovery?: RecoveryListener; timing?: TimingListener },
  onRead?: (read: VideoRead | null) => void,
  hostTurn?: string,
  prepare?: (settings: Settings, route: ReadyRoute) => void,
  steering?: Steering,
  attemptSignal = options.signal,
): AsyncGenerator<StreamChunk> {
  let secret: string | undefined
  let transport: Transport | undefined
  let workStarted = false
  let budget: RetryBudget | undefined
  const handoffKey = JSON.stringify([hostTurn, options.sessionId, options.provider, options.model])
  let pendingUsage: unknown
  let previousUsage: TokenUsage | undefined, continued = false, steered = false, followedUp = false
  let fallback: ReturnType<typeof steerFallback>
  let priorTokens: number | undefined, billed: number | undefined
  const reads = new Map<string, VideoRead>()
  try {
    const { signal, sessionId, provider, purpose, model } = options
    signal?.throwIfAborted()
    const runtime = await whileActive(resolveRuntime(), signal)
    signal?.throwIfAborted()
    const { settings } = runtime
    transport = runtime.transport
    if (settings.configurationError) {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        message: settings.configurationError, code: 'INVALID_CONFIGURATION',
      } } }
      return
    }
    secret = settings.apiKey
    const projected = await whileActive(projectOptions(options, projection, settings), signal)
    signal?.throwIfAborted()
    const turn = sessionId && !purpose ? hostTurn ?? turnKey(options.messages) : undefined
    let clock: TurnClock | undefined
    let request = buildCreateBody(settings, projected, { transport, profile: projection.profile })
    const newMapper = () => new ResponseStreamMapper({ provider, model, baseURL: settings.baseURL, source: settings.source,
      persistent: settings.persistent && !purpose }, secret, record(request.body.stream_options).reasoning_summary_delivery === 'sequential_cutoff')
    let mapper = newMapper()
    const items: Fields[] = []
    if (attemptSignal && !purpose) {
      const saved = handoffs.get(attemptSignal)
      if (saved?.key === handoffKey) {
        budget = saved.budget
        handoffs.delete(attemptSignal)
      }
    }
    // Only record time ranges, not the provider’s signed references, audio or frames.
    function recordRead(item: Fields) {
      if (!projected.videos || item.type !== 'video_read_call' || item.execution === 'client') return
      const id = nonempty(item.file_id) ?? nonempty(item.video_id)
      const origin = (id && projected.videos.get(id)) || (projected.videos.size === 1 ? projected.videos.values().next().value : undefined)
      const read = { ...origin, start: item.start_seconds, end: item.end_seconds }
      if (!isVideoRead(read)) return
      const key = nonempty(item.call_id) ?? nonempty(item.id) ?? JSON.stringify(read)
      if (reads.has(key) || reads.size >= 256) return
      reads.set(key, read)
      onRead?.(read)
    }
    const content: ContentBlock[] = []
    let timer = new ResponseTimer(), timing: ReturnType<ResponseTimer['finish']> | undefined
    let finish: StreamChunk | undefined
    let requestPath: RequestPath | undefined
    const send = (config: Settings) => {
      if (!clock && config.persistent && config.localClock && !purpose) {
        clock = sampleClock(request.body, request.previousClock, turn)
      }
      budget ??= new RetryBudget(config.streamMaxRetries ?? 5, runtime.transport)
      return runTransport(config, runtime.transport, {
        steering, budget,
        ...request, sessionId, provider, purpose, signal, turnKey: turn, onRecovery: onTransport?.recovery,
        resetPartial() {
          // DSH cannot retract a published block or a committed steer. Its agent
          // must discard that attempt and reassemble the next one from scratch.
          if (mapper.blockCount || mapper.hasPendingTool || continued) return false
          items.length = 0
          mapper = newMapper()
          pendingUsage = undefined
          workStarted = false
          if (reads.size) { reads.clear(); onRead?.(null) }
          return true
        },
        onReady: !continued && prepare ? (route => {
          try { prepare(config, route) } catch { /* Speculation must not terminate a foreground reply. */ }
        }) : undefined,
        onTransport(mode, path) {
          timer = new ResponseTimer()
          requestPath = path
          onTransport?.(mode, path)
        },
      })
    }
    async function* events(): AsyncGenerator<ResponseEvent> {
      let current = settings
      for (;;) {
        let next: typeof request | undefined
        try {
          for await (const event of send(current)) {
            signal?.throwIfAborted()
            if (event.type === 'response.output_item.done') items.push(record(event.item))
            if (isBoundary(event)) items.length = 0
            if (purpose || steered || !mapper.shouldFollowUp(event)) { yield event; continue }
            const segment = completedSegment(event, items)
            const output = projectCompletedOutput(segment)
            if (!segment?.id || !output) {
              throw new TransportError('Invalid follow-up response', { code: 'MALFORMED_RESPONSE' })
            }
            next = { ...request, precedingResponseId: segment.id,
              body: { ...request.body, input: [...request.body.input, ...output] } }
            yield followUpBoundary(event)
          }
          // Exhausting the generator commits and releases this exact WS lease first.
          if (!next) return
          signal?.throwIfAborted()
          request = next
          budget = undefined
          items.length = 0
        } catch (error) {
          if (continued) throw error
          current = error instanceof LiteRejected ? useStandardResponses(current, error) : useLocalClock(current, error)
          signal?.throwIfAborted()
          request = buildCreateBody(current, projected, { transport: runtime.transport, profile: projection.profile })
          items.length = 0
          mapper = newMapper()
        }
      }
    }
    for await (const event of events()) {
      signal?.throwIfAborted()
      timer.observe(event)
      const bufferingNow = buffering(event)
      if (bufferingNow !== undefined) onTransport?.recovery?.(bufferingNow ? { kind: 'buffering' } : null)
      if (isBoundary(event)) timer = new ResponseTimer()
      else if (terminalType(event) === 'completed') {
        timing = timer.finish(nonempty(record(event.response).id), usageOf(mergeUsage(pendingUsage, eventUsage(event)))?.outputTokens)
      }
      const failedPredecessor = failedSteerPredecessor(event)
      workStarted ||= hasResponseWork(event) || !!failedPredecessor
      fallback ??= steerFallback(event)
      if (projected.videos) {
        recordRead(record(event.item))
        const finalOutput = record(event.response).output
        if (Array.isArray(finalOutput)) for (const value of finalOutput) recordRead(record(value))
      }
      // Some relays report cumulative usage before the terminal snapshot. Emit it at most once.
      if (failedPredecessor) {
        previousUsage = combined(previousUsage, usageOf(mergeUsage(pendingUsage, eventUsage(failedPredecessor))))
        pendingUsage = undefined
      } else if (isBoundary(event)) {
        continued = true
        steered ||= event.type === 'codex-ws/steered'
        followedUp ||= event.type === 'codex-ws/follow-up'
        previousUsage = combined(previousUsage, usageOf(mergeUsage(pendingUsage, eventUsage(event))))
        priorTokens = previousUsage?.totalTokens
        pendingUsage = undefined
      } else pendingUsage = mergeUsage(pendingUsage, eventUsage(event))
      for (const chunk of mapper.handleEvent(event)) {
        signal?.throwIfAborted()
        if (chunk.type === 'finish') finish = chunk
        else {
          if (chunk.type === 'block-end') content[chunk.index] = chunk.block
          if (chunk.type === 'usage') {
            const usage = combined(previousUsage, usageOf(pendingUsage) ?? chunk.usage)!
            billed = usage.totalTokens
            previousUsage = pendingUsage = undefined
            yield { ...chunk, usage }
          } else yield chunk
        }
      }
      // Close a rejected lease before it can commit a misleading "completed" snapshot.
      if (finish?.type === 'finish' && finish.reason.kind !== 'stop' && finish.reason.kind !== 'tool-calls') break
    }
    // Release the socket first. DSH consumers are free to stop as soon as they receive finish.
    signal?.throwIfAborted()
    if (!purpose && sessionId && finish?.type === 'finish' && finish.replayState) {
      const replay = finish.replayState
      const response: Fields = { ...record(replay.response), codexWsPath: requestPath }
      if (timing) {
        response.codexWsTiming = timing
        onTransport?.timing?.(timing)
      }
      if (clock) response.codexWsClock = clock
      const { body } = request
      if (reads.size) response.codexWsVideoReads = [...reads.values()]
      const id = nonempty(response.responseId)
      if (continued) {
        if (steered) response.codexWsSteered = true
        if (followedUp) response.codexWsFollowUp = true
        const total = billed ?? combined(previousUsage, usageOf(pendingUsage))?.totalTokens
        if (total && priorTokens && priorTokens < total) {
          response[followedUp ? 'codexWsSegmentUsage' : 'codexWsSteerUsage'] = { total, priorTokens }
        }
      }
      if (fallback) response.codexWsSteerFallback = fallback
      if (!continued && !fallback && body.prompt_cache_key && finish.reason.kind === 'stop' && id && content.length && replay.blocks?.length === content.length) {
        response.codexWsBinding = answerBinding(settings, provider, body, id, content, replay.blocks)
      }
      finish = { ...finish, replayState: { ...replay, response } }
    }
    const usage = combined(previousUsage, usageOf(pendingUsage))
    if (usage) yield { type: 'usage', usage }
    finish ??= errorFinish(new TransportError('Stream ended without a terminal response event', { code: 'STREAM_CLOSED' }))
    yield guardReplay(finish, workStarted)
  } catch (error) {
    if (options.signal?.aborted) {
      yield abortedFinish()
      return
    }
    if (error instanceof Error && 'code' in error && error.code === 'IMAGE_OFFLOAD_REQUIRED' &&
        'offloadImages' in error && typeof error.offloadImages === 'number') {
      const { code, message, offloadImages } = error
      yield { type: 'finish', reason: { kind: 'error', failure: { code, message, offloadImages } } }
      return
    }
    if (error instanceof TransportError && error.phase === 'connect' && transport === 'websocket') {
      error.message += ' — WebSocket 连接失败，当前渠道设为仅 WebSocket'
    }
    if (error instanceof TransportError) {
      workStarted ||= error.workStarted
      pendingUsage = mergeUsage(pendingUsage, error.usage)
    }
    if (error instanceof TransportError && error.retryAtHost && !continued) {
      if (attemptSignal && budget && !options.purpose) handoffs.set(attemptSignal, { key: handoffKey, budget })
      const failure = { code: 'TRANSPORT', message: safeMessage(error.message, secret) }
      yield { type: 'finish', reason: { kind: 'error', failure } }
      return
    }
    const usage = combined(previousUsage, usageOf(pendingUsage))
    if (usage) yield { type: 'usage', usage }
    yield guardReplay(errorFinish(error, { secret }), workStarted || continued)
  } finally {
    if (reads.size) onRead?.(null)
  }
}
