import type { ReactElement } from 'react'
import { isProviderState, isRecord, type PreferencePatch, type ProviderState } from '../shared/contracts.ts'
import type { ChatEntry } from './progress.ts'
import type { RailEntry } from './video-attachments.ts'

interface Directory {
  subscribe(onChange: () => void): () => void
  getSnapshot(): unknown
}
interface Selection { provider: string; model: string; reasoningEffort?: string }
interface ModelDirectory {
  store: Directory
  select(selection: Selection): Promise<{ ok: boolean; error?: { message?: string } }>
}
export interface CardProps {
  provider: { provider: string }
  configured: boolean
}
export interface StatusProps {
  sessionId?: string
  directory?: Directory
  selectEffort?: ModelDirectory['select']
}
export interface MenuProps extends StatusProps {
  locked: boolean
  reportFailure(message: string): void
}

interface WorkspaceLocation { path: string; hostId?: string }
interface WorkspaceSession {
  executionWorkingDirectory(): string | undefined
  projections: { faceOf(key: 'workingDirectoryHost'): { getSnapshot(): unknown } }
}

export interface WebContext {
  get?(service: string): unknown
  sessions?: {
    binding(sessionId: string): {
      session?: WorkspaceSession
      eventSource: { getSnapshot(): { entries: readonly { event: { seq: number; type: string; data: unknown } }[] } }
    } | undefined
  }
  typert: { remotes: { get(endpoint: string): { parameters: readonly { wire: string }[] } | undefined } }
  slots: {
    inject(name: string, setup: () => unknown): void
    entriesOfSlot(name: 'conversation.input.attachments'): readonly RailEntry[]
    entriesOfSlot(name: string): readonly ChatEntry[]
    subscribe(name: string, callback: () => void): () => void
    register<Props>(options: {
      name: string
      key?: string
      id?: string
      order?: number
      priority?: number
      select?(owner: unknown): unknown
      locale?: string
      inject?(sessionId: unknown): object
    }, component: (props: Props) => ReactElement | null): () => void
  }
  modelDirectories: { directoryFor(sessionId: string): ModelDirectory }
  remote: {
    $on(name: string, callback: () => void): () => void
    workspaceFiles?: {
      readBytes(sessionId: string, location: string | WorkspaceLocation, options: { range: { offset: number } }, signal: AbortSignal): Promise<unknown>
    }
  }
  on(name: string, callback: () => void): () => void
  effect(setup: () => () => void, label: string): void
}

declare global {
  interface Window {
    __ModuleLoader__?: {
      load(entry: {
        id: string
        factory(require: {
          (name: 'react'): typeof import('react')
          (name: 'react-dom'): { createPortal(children: import('react').ReactNode, target: Element, key?: string): ReactElement }
        }): {
          inject: string[]
          apply(ctx: WebContext): void
        }
      }): void
    }
  }
}

export function sessionDirectory(ctx: WebContext, sessionId: unknown): StatusProps {
  if (typeof sessionId !== 'string' || !sessionId) return {}
  try {
    const directory = ctx.modelDirectories.directoryFor(sessionId)
    return { sessionId, directory: directory.store,
      selectEffort: typeof directory.select === 'function' ? selection => directory.select(selection) : undefined }
  } catch { return {} } // A session may detach while the view is unmounting.
}

export function registerViews(ctx: WebContext, Card: (props: CardProps) => ReactElement | null,
  Status: (props: StatusProps) => ReactElement | null, Menu: (props: MenuProps) => ReactElement | null, refresh: () => void) {
  const { slots } = ctx
  if (typeof slots?.inject !== 'function' || typeof slots.register !== 'function') return
  const card = 'settings.models.provider-card'
  slots.inject(card, () => slots.register({ name: card, key: 'llm-pi-ai' }, Card))
  const right = 'conversation.input.right'
  slots.inject(right, () => slots.register<StatusProps>({
    name: right, id: 'codex-ws-status', order: 1000,
    inject: sessionId => sessionDirectory(ctx, sessionId),
  }, Status))
  const options = 'conversation.input.model.options'
  slots.inject(options, () => slots.register<MenuProps>({
    name: options, id: 'codex-ws-persistent', order: -100,
    inject: sessionId => sessionDirectory(ctx, sessionId),
  }, Menu))

  ctx.effect(() => {
    const disposers = [
      ctx.remote.$on('settings/document-updated', refresh),
      ctx.remote.$on('llm/adapters-updated', refresh),
      ctx.on('connection/reset', refresh),
    ]
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      for (const dispose of disposers) dispose()
    }
  }, 'codex-ws: refresh provider settings')
}

export const STATE_ROUTE = 'codex-ws/state'

export async function selectPersistent(sessionId: string, provider: string, model: string, persistent: boolean) {
  const response = await fetch(STATE_ROUTE, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, provider, model, persistent }),
  })
  if (!response.ok) throw Error('Persistent selection unavailable')
  const value: unknown = await response.json()
  if (!isRecord(value) || value.persistent !== persistent) throw Error('Persistent selection not confirmed')
}

export async function request(init?: RequestInit) {
  const response = await fetch(STATE_ROUTE, init)
  if (!response.ok) throw Error(response.status === 409 ? 'Model unavailable' : 'Provider settings unavailable')
  const value: unknown = await response.json()
  if (!isRecord(value) || !Array.isArray(value.providers) || !value.providers.every(isProviderState)) {
    throw Error('Unexpected provider settings')
  }
  return value.providers
}

/** The settings cards and composer observe the same host snapshot. */
export function createProviderStore() {
  let snapshot: ProviderState[] = []
  let revision = 0
  const listeners = new Set<() => void>()
  const publish = (rows: ProviderState[]) => {
    snapshot = rows
    for (const listener of listeners) listener()
  }

  async function refresh() {
    if (!listeners.size) return
    const version = ++revision
    const rows = await request().catch(() => [])
    if (version === revision) publish(rows)
  }

  async function save(provider: string, patch: PreferencePatch) {
    const rows = await request({
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider, ...patch }),
    })
    const updated = rows.find(row => row.provider === provider)
    if (!updated) throw Error('Provider unavailable')
    // Only merge the edited row. Concurrent writes to different cards can arrive out of order.
    revision++
    publish(snapshot.map(row => row.provider === provider ? updated : row))
  }

  return {
    refresh, save,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (listeners.size === 1) void refresh()
      return () => { listeners.delete(listener) }
    },
  }
}
