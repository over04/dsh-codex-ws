import type { IncomingMessage, ServerResponse } from 'node:http'
import type { FileAttachmentRef, ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import type LlmRuntime from '@deepseek-ai/dsh-llm'
import type { CompactionServices } from './compaction.ts'

export interface PresetAgent { ctx: unknown; session?: { id?: string; seq: number; snapshotEvents(offset: number): readonly unknown[] } }

// Only these services are available on every supported DSH composition.
// Optional services must be retrieved via get() on the Cordis context proxy.
interface OptionalServices extends CompactionServices {
  agents: {
    list(): PresetAgent[]
    get(sessionId: string): PresetAgent | undefined
    turnBoundaryOf?(session: NonNullable<PresetAgent['session']>): { openTurnStartSeq: number | null }
  }
  agentPresets: {
    serviceFor<K extends keyof CompactionServices>(agent: PresetAgent, name: K): CompactionServices[K] | undefined
  }
  credentials: { resolve(key: string): Promise<{ value: unknown } | undefined> }
  launchEnvironment: { get(key: string): { value: unknown } | undefined }
  attachments: {
    readFileStream(ref: FileAttachmentRef, signal?: AbortSignal): AsyncIterable<Uint8Array>
    fileHostPath?(ref: FileAttachmentRef): string | undefined
    readImageRequest(ref: ImageAttachmentRef, target: ImageRequestTarget, signal?: AbortSignal): Promise<RequestImageAttachment>
  }
}

type Stream = AsyncIterable<StreamChunk>
export interface HostContext {
  llm: Pick<LlmRuntime, 'listProviders' | 'listConfigurableProviders' | 'resolveModelInfo' | 'imageRequestTarget'> & {
    // Optional in DSH, unlike the public attachment API.
    fileReadPath?(file: FileAttachmentRef): unknown
  }
  settings?: { describe(options: { redactSecrets: true }): { ns: string; value: unknown }[] }
  connection?: { requestRejection(req: IncomingMessage): number | undefined }
  webServer: {
    register(route: {
      kind: 'exact'
      auth?: 'required'
      path: string
      handler(req: IncomingMessage, res: ServerResponse): Promise<void>
    }): () => void
  }
  get<K extends keyof OptionalServices>(key: K): OptionalServices[K] | undefined
  inject?(services: (keyof OptionalServices)[], setup: (scope: HostContext) => void): void
  on(name: 'agent/pre-step', listener: (event: { agent: PresetAgent; step: number; messages: Message[] },
    next: () => Promise<unknown>) => Promise<unknown>, options: { prepend: true }): void
  on(name: 'agent/created' | 'agent/disposed', listener: (event: { agent: PresetAgent }) => void): void
  on(name: 'agent-preset/selected', listener: (sessionId: string) => void): void
  on(name: 'llm/stream', listener: (options: GenerateOptions, next: () => Stream) => Stream): void
  effect(setup: () => () => void, label: string): void
}
