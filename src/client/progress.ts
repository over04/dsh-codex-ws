import type { ComponentType } from 'react'
import { STATE_ROUTE, type WebContext } from './adapter.ts'

export interface ChatProps {
  sessionId: string
  node: {
    id: string
    data: { kind?: string; status?: string; command?: { outcome: unknown }; compaction?: unknown
      messageId?: string }
  }
  t(key: string, params?: object): string
}

export interface ChatEntry {
  options: { key?: string; priority?: number }
  component: ComponentType<ChatProps>
  locale?: string
  inject?(sessionId: unknown): object
}

/** Reuse Chat’s actual row, including its preview hooks and completed/error states. */
export function registerProgress(slots: WebContext['slots'], React: typeof import('react'), chinese: () => boolean,
  useRemoteEnabled: (sessionId?: string) => string | undefined) {
  if (typeof slots?.entriesOfSlot !== 'function') return
  const name = 'conversation.chat.node'
  for (const key of ['compaction', 'manual-compaction']) {
    slots.inject(name, () => {
      let stop: (() => void) | undefined
      function mount() {
        const entry = slots.entriesOfSlot(name).find(row => row.options.key === key)
        if (!entry || entry.locale !== 'chat' || (entry.options.priority ?? 0) !== 0) return
        stop?.()
        stop = slots.register<ChatProps>({ name, key, priority: -1, locale: entry.locale, inject: entry.inject }, props => {
          const { sessionId, node: { id, data }, t } = props
          const running = key === 'compaction'
            ? data.kind === 'compaction-progress' && data.status === 'running'
            : data.command?.outcome === null && data.compaction === null
          const provider = useRemoteEnabled(running ? sessionId : undefined)
          const query = provider && sessionId && id ? new URLSearchParams({ sessionId, provider, compaction: id }).toString() : null
          const [remote, setRemote] = React.useState('')
          React.useEffect(() => {
            if (!query) return
            const stream = new EventSource(STATE_ROUTE + '?' + query)
            stream.onmessage = event => setRemote(event.data === 'true' ? query : '')
            stream.onerror = () => setRemote('')
            return () => stream.close()
          }, [query])
          const translate: ChatProps['t'] = (label, params) => label === 'message.compaction.running'
            ? (chinese() ? '远程压缩进行中...' : 'Remote compaction in progress') : t(label, params)
          return React.createElement(entry.component, query && remote === query ? { ...props, t: translate } : props)
        })
      }
      // Chat may still be registering its default rows when the slot first appears.
      mount()
      stop ??= slots.subscribe(name, mount)
      return () => stop?.()
    })
  }
}
