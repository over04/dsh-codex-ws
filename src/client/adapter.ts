import type { ReactElement } from 'react'
import { isRecord, isTransport, record, type Endpoint, type PublicState } from '../shared/contracts.ts'

interface Selection {
  provider: string | null
  model: string | null
}

interface Projection {
  subscribe(onChange: () => void): () => void
  getSnapshot(): unknown
}
interface ToggleProps {
  providerStore?: ReturnType<typeof providerStoreOf>
}

interface WebContext {
  slots?: {
    inject(name: string, setup: () => unknown): void
    register(options: {
      name: string
      id: string
      order: number
      label: string
      inject(sessionId: unknown): ToggleProps
    }, component: (props: ToggleProps) => ReactElement | null): unknown
  }
  sessions: {
    binding(id: string): { session: { projections: { faceOf(name: string): Projection | undefined } } }
  }
}

declare global {
  interface Window {
    __ModuleLoader__?: {
      load(entry: {
        id: string
        factory(require: (name: 'react') => typeof import('react')): {
          inject: string[]
          apply(ctx: WebContext): void
        }
      }): void
    }
  }
}

const stringOrNull = (value: unknown) => typeof value === 'string' ? value : null

/** React requires an identical snapshot until the selected pair changes. */
function providerStoreOf(source: Projection) {
  let last: Selection = { provider: null, model: null }
  return {
    subscribe: (onChange: () => void) => source.subscribe(onChange),
    getSnapshot() {
      const selection = record(record(source.getSnapshot()).next)
      const provider = stringOrNull(selection.provider)
      const model = stringOrNull(selection.model)
      if (last.provider !== provider || last.model !== model) last = { provider, model }
      return last
    },
  }
}

export function registerToggle(ctx: WebContext, component: (props: ToggleProps) => ReactElement | null) {
  const { slots } = ctx
  if (typeof slots?.inject !== 'function' || typeof slots.register !== 'function') return
  const name = 'conversation.input.right'
  slots.inject(name, () => slots.register({
    name, id: 'codex-ws-transport', order: 40, label: 'Codex WS',
    inject(sessionId) {
      if (typeof sessionId !== 'string') return {}
      try {
        const face = ctx.sessions.binding(sessionId).session.projections.faceOf('modelSelection')
        if (typeof face?.subscribe === 'function' && typeof face.getSnapshot === 'function') {
          return { providerStore: providerStoreOf(face) }
        }
      } catch { /* Sessions may detach before the slot unmounts. */ }
      return {}
    },
  }, component))
}

function isEndpoint(value: unknown): value is Endpoint {
  return isRecord(value) && typeof value.baseURL === 'string' && typeof value.hasKey === 'boolean'
}

type ViewState = Pick<PublicState, 'transport' | 'fast' | 'providers' | 'defaultProvider' | 'defaultModel'>
export type { ToggleProps, ViewState }

/** Normalize both the current response and the original single-provider cache. */
export function readState(value: unknown): ViewState | null {
  if (!isRecord(value) || !isTransport(value.transport)) return null
  const providers: ViewState['providers'] = []
  if (Array.isArray(value.providers)) {
    for (const item of value.providers) {
      if (isRecord(item) && typeof item.provider === 'string' && isEndpoint(item.endpoint)) {
        providers.push({ provider: item.provider, endpoint: item.endpoint })
      }
    }
  } else if (value.providerAvailable !== false && isEndpoint(value.endpoint)) {
    providers.push({ provider: 'openai', endpoint: value.endpoint })
  }
  return {
    transport: value.transport, fast: value.fast === true, providers,
    defaultProvider: stringOrNull(value.defaultProvider),
    defaultModel: stringOrNull(value.defaultModel),
  }
}
