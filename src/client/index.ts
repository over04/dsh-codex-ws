import { createProviderStore, registerViews, sessionDirectory, STATE_ROUTE, type CardProps, type StatusProps } from './adapter.ts'
import { registerProgress } from './progress.ts'
import { FAST_MODES, TRANSPORTS, record, type ActiveTransport, type Preferences } from '../shared/contracts.ts'

const styles = `
.dsh-codex-ws {
  display:grid; grid-column:1 / -1; gap:12px; min-width:0; font-size:13px; line-height:20px;
  color:var(--dsw-alias-label-primary); container-type:inline-size;
}
/* Stay in sync with an unsaved protocol change in the same editor. */
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-ws { display:none }
.dsh-codex-ws .mode {
  display:flex; align-items:center; justify-content:space-between; gap:12px; width:100%; padding:0;
  min-height:32px; border:0; border-radius:6px; background:transparent; color:inherit;
  font:inherit; font-weight:500; text-align:start; cursor:pointer;
}
.dsh-codex-ws .track {
  display:flex; align-items:center; flex:none; border-radius:99px; width:36px; height:22px;
  box-sizing:border-box; padding:3px; background:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dsh-codex-ws .track::before {
  content:""; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-label-primary-foreground);
}
.dsh-codex-ws [aria-checked=true] .track { justify-content:flex-end; background:var(--dsw-alias-button-primary-fill) }
.dsh-codex-ws .choices { display:grid; grid-template-columns:1fr 1fr; gap:16px }
.dsh-codex-ws .choices > :last-child { grid-column:1 / -1 }
.dsh-codex-ws .label { display:block; font-weight:500; margin-bottom:6px }
.dsh-codex-ws .options {
  display:flex; gap:2px; padding:3px; border-radius:10px;
  background:var(--dsw-alias-interactive-bg-hover);
}
.dsh-codex-ws .options button {
  flex:1 0 auto; min-height:32px; padding:4px 7px; border:0; border-radius:7px; background:transparent;
  font:inherit; font-size:12px; color:var(--dsw-alias-label-secondary); cursor:pointer; white-space:nowrap;
}
.dsh-codex-ws .options button:hover { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-interactive-bg-hover) }
.dsh-codex-ws .options button[aria-pressed=true] {
  background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); font-weight:500;
}
.dsh-codex-ws button:disabled { cursor:wait }
.dsh-codex-ws button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
.dsh-codex-ws [role=alert] { color:var(--dsw-alias-state-error-primary) }
@container (max-width: 510px) {
  .dsh-codex-ws .choices { grid-template-columns:1fr; gap:10px }
  .dsh-codex-ws .options button { min-height:36px }
}
@container (max-width: 255px) {
  .dsh-codex-ws .options button { flex:1 1 auto; white-space:normal; padding:3px; overflow-wrap:anywhere }
}`

window.__ModuleLoader__?.load({
  id: 'dsh-codex-ws',
  factory(require) {
    const React = require('react')
    const { createElement: h, useEffect, useState, useSyncExternalStore } = React
    const store = createProviderStore()
    const useProviders = () => useSyncExternalStore(store.subscribe, store.getSnapshot)
    const chinese = () => document.documentElement.lang.toLowerCase().startsWith('zh')

    // The provider-card seat is outside the form. Portal into this row's native
    // fold body, so DSH owns folding, keyboard handling and editor lifetime.
    function AdvancedMount({ children }: { children?: import('react').ReactNode }) {
      const anchor = React.useRef<HTMLSpanElement>(null)
      const [target, setTarget] = useState<HTMLElement | null>(null)
      React.useLayoutEffect(() => {
        const row = anchor.current?.closest('li')
        if (!row) return
        const locate = () => {
          // Current DSH uses FoldSection; 0.2.2 uses details. The endpoint is a
          // direct field, unlike model-name inputs nested inside the model list.
          const bodies = row.querySelectorAll<HTMLElement>('section[aria-label] > div[id], details > div')
          const body = Array.from(bodies).find(node => node.querySelector(':scope > div > input[type="text"][aria-label]'))
          setTarget(body ?? null)
        }
        locate()
        const observer = new MutationObserver(locate)
        observer.observe(row, { childList: true, subtree: true })
        return () => observer.disconnect()
      }, [])
      return h(React.Fragment, null, h('span', { ref: anchor, hidden: true }),
        target && require('react-dom').createPortal(children, target))
    }

    function ProviderCard({ provider, configured }: CardProps) {
      const row = useProviders().find(item => item.provider === provider.provider)
      const [pending, setPending] = useState(false)
      const [error, setError] = useState('')
      if (!configured || !row) return null
      const zh = chinese()
      const save = async (patch: Partial<Preferences>) => {
        if (pending) return
        setPending(true)
        setError('')
        try { await store.save(provider.provider, patch) }
        catch { setError(zh ? '保存失败，请重试。' : 'Could not save. Please retry.') }
        finally { setPending(false) }
      }
      const group = <T extends string>(label: string, options: readonly T[], names: Record<T, string>,
        selected: T, change: (value: T) => void) =>
        h('div', { role: 'group', 'aria-label': label },
          h('span', { className: 'label' }, label),
          h('div', { className: 'options' }, options.map(value =>
            h('button', {
              key: value, type: 'button', 'aria-pressed': selected === value, disabled: pending,
              onClick: () => { if (selected !== value) change(value) },
            }, names[value]))))
      const name = zh ? 'Codex 模式' : 'Codex mode'
      return h(AdvancedMount, null, h('div', { className: 'dsh-codex-ws', 'aria-busy': pending },
        h('style', null, styles),
        h('button', { className: 'mode', type: 'button', role: 'switch', 'aria-label': name,
          'aria-checked': row.enabled, disabled: pending, onClick: () => save({ enabled: !row.enabled }) },
          name,
          h('span', { className: 'track', 'aria-hidden': true })),
        row.enabled && h('div', { className: 'choices' },
          group(zh ? '传输方式' : 'Transport', TRANSPORTS, {
            auto: zh ? 'WS 优先' : 'WS first', websocket: 'WebSocket', sse: 'SSE',
          }, row.transport, transport => save({ transport })),
          group(zh ? '加速模式' : 'Speed', FAST_MODES, {
            disabled: zh ? '禁用' : 'Off', fast: 'Fast', ultrafast: 'Ultrafast',
          }, row.fast, fast => save({ fast })),
          group(zh ? '远程压缩' : 'Remote compaction', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.remoteCompact ? 'on' : 'off', value => save({ remoteCompact: value === 'on' }))),
        error && h('div', { role: 'alert' }, error)))
    }

    function AutoStatus({ query }: { query: string }) {
      const [active, setActive] = useState<ActiveTransport>('websocket')
      useEffect(() => {
        const stream = new EventSource(STATE_ROUTE + '?' + query)
        stream.onmessage = ({ data }) => {
          if (data === 'websocket' || data === 'sse') setActive(data)
        }
        return () => stream.close()
      }, [query])
      return h(Badge, { active, auto: true })
    }

    function Badge({ active, auto }: { active: ActiveTransport; auto?: boolean }) {
      const label = active === 'sse' ? 'SSE' : 'WS'
      const title = (active === 'sse' ? 'SSE' : 'WebSocket') +
        (auto ? (chinese() ? ' · WS 优先' : ' · WS first') : '')
      return h('span', {
        className: 'dsh-codex-ws-status', role: 'status', title,
        style: {
          display: 'inline-flex', alignItems: 'center', flexShrink: 0, userSelect: 'none',
          fontSize: 11, fontWeight: 600, lineHeight: '19px', letterSpacing: '.02em', padding: '0 6px',
          borderRadius: 6, background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-secondary)',
        },
      }, label)
    }

    const empty = () => null
    const noopSubscribe = () => () => {}
    function useSelected({ sessionId, directory }: StatusProps) {
      const providers = useSyncExternalStore(sessionId ? store.subscribe : noopSubscribe, store.getSnapshot)
      const snapshot = useSyncExternalStore(directory?.subscribe ?? noopSubscribe, directory?.getSnapshot ?? empty)
      const { provider, model } = record(record(snapshot).current)
      return { row: providers.find(item => item.provider === provider && item.enabled), model }
    }

    function TransportStatus(props: StatusProps) {
      const { sessionId } = props
      const { row, model } = useSelected(props)
      if (!row || !sessionId || typeof model !== 'string') return null
      if (row.transport !== 'auto') return h(Badge, { active: row.transport })
      const query = new URLSearchParams({ sessionId, provider: row.provider, model }).toString()
      return h(AutoStatus, { key: query, query })
    }

    return {
      inject: ['slots', 'remote', 'modelDirectories'],
      apply(ctx) {
        registerViews(ctx, ProviderCard, TransportStatus, store.refresh)
        registerProgress(ctx.slots, React, chinese, function useRemoteEnabled(sessionId) {
          return useSelected(sessionDirectory(ctx, sessionId)).row?.remoteCompact === true
        })
      },
    }
  },
})
