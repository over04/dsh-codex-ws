import { isGptModel } from '../shared/contracts.ts'
import { readState, registerToggle, type ToggleProps, type ViewState } from './adapter.ts'

window.__ModuleLoader__?.load({
  id: 'dsh-codex-ws',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useSyncExternalStore } = React

    const STATE_ROUTE = 'codex-ws/state'
    const CACHE_KEY = 'dsh-codex-ws:v4'
    const subscribeNothing = () => () => {}
    const snapshotNothing = () => null

    const ICONS = {
      ws: h(
        'svg',
        { viewBox: '0 0 24 24', width: 13, height: 13, 'aria-hidden': true },
        h('path', { d: 'M13 2 3.5 13.5h6L8 22l10.5-12h-6L13.8 2z', fill: 'currentColor' }),
      ),
      sse: h(
        'svg',
        { viewBox: '0 0 24 24', width: 13, height: 13, 'aria-hidden': true },
        h('path', {
          d: 'M2.5 12h4l2.5-6.5L14 18.5 16.5 12h5',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      ),
    }

    let mounts = 0
    function ensureStyles() {
      mounts++
      if (document.getElementById('dsh-codex-ws-style')) return
      const style = document.createElement('style')
      style.id = 'dsh-codex-ws-style'
      style.textContent = [
        '.dsh-codex-ws-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 9px;border-radius:9999px;border:1px solid color-mix(in srgb,currentColor 28%,transparent);background:transparent;color:inherit;font-size:11px;font-weight:600;line-height:1;cursor:pointer;user-select:none;transition:opacity .15s,background .15s,border-color .15s;white-space:nowrap}',
        '.dsh-codex-ws-btn:hover{border-color:color-mix(in srgb,currentColor 55%,transparent)}',
        '.dsh-codex-ws-btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}',
        '.dsh-codex-ws-btn[data-pending="true"]{opacity:.55;cursor:wait}',
        '.dsh-codex-ws-btn[data-mode="websocket"]{background:color-mix(in srgb,#10a37f 16%,transparent);border-color:color-mix(in srgb,#10a37f 55%,transparent);color:#10a37f}',
        '.dsh-codex-ws-btn[data-mode="websocket"]:hover{background:color-mix(in srgb,#10a37f 26%,transparent)}',
        '.dsh-codex-ws-btn[data-error="true"]{color:#e5484d;border-color:color-mix(in srgb,#e5484d 60%,transparent)}',
      ].join('\n')
      document.head.appendChild(style)
    }

    function TransportToggle({ providerStore }: ToggleProps) {
      const [state, setState] = useState<ViewState | null>(null)
      const [pending, setPending] = useState(false)
      const [error, setError] = useState(false)
      /** The session's live provider/model pair, null while unknown. */
      const provider = useSyncExternalStore(
        providerStore ? (onChange) => providerStore.subscribe(onChange) : subscribeNothing,
        providerStore ? () => providerStore.getSnapshot() : snapshotNothing,
        snapshotNothing,
      )

      useEffect(() => {
        ensureStyles()
        let alive = true
        fetch(STATE_ROUTE, { headers: { accept: 'application/json' } })
          .then(response => response.ok ? response.json() : null)
          .then(readState)
          .then((data) => {
            if (!alive || !data) return
            setState(data)
            try {
              localStorage.setItem(CACHE_KEY, JSON.stringify(data))
            } catch {}
          })
          .catch(() => {})
        try {
          const cached = localStorage.getItem(CACHE_KEY)
          if (cached) setState(readState(JSON.parse(cached)))
        } catch {}
        return () => {
          alive = false
          if (--mounts === 0) document.getElementById('dsh-codex-ws-style')?.remove()
        }
      }, [])

      useEffect(() => {
        if (!error) return
        const timer = setTimeout(() => setError(false), 1600)
        return () => clearTimeout(timer)
      }, [error])

      const toggle = useCallback(async (field: 'fast' | 'transport') => {
        if (!state || pending) return
        const patch = field === 'fast'
          ? { fast: state.fast !== true }
          : { transport: state.transport === 'sse' ? 'websocket' : 'sse' }
        setPending(true)
        setError(false)
        try {
          const response = await fetch(STATE_ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const data = readState(await response.json())
          if (!data) throw Error('Invalid toggle state')
          setState(data)
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify(data))
          } catch {}
        } catch {
          setError(true)
        } finally {
          setPending(false)
        }
      }, [state, pending])

      if (state === null) return null
      // A blank session uses the default selection as a pair. Never combine a
      // selected provider with a different provider's default model or endpoint.
      const current = provider?.provider ?? state.defaultProvider ?? null
      const model = provider?.provider ? provider.model : state.defaultModel
      const route = state.providers.find((entry) => entry.provider === current)
      if (!providerStore || !route || (current !== 'openai' && !isGptModel(model))) {
        return null
      }

      const mode = state.transport === 'sse' ? 'sse' : 'ws'
      const host = (() => {
        try {
          return new URL(route.endpoint?.baseURL ?? '').host
        } catch {
          return ''
        }
      })()
      const keyHint = route.endpoint?.hasKey === false ? '（尚未解析到 API Key，WS / Fast 不会生效）' : ''
      const title =
        state.transport === 'sse'
          ? `SSE 流式（${state.fast ? 'Fast：插件 Responses 接口' : `${current} 渠道直连`}）· 点击改走 WS 模式${host ? `（${host}）` : ''}${keyHint}`
          : `WS 模式 · ${current} 渠道经 ${host || '中转站'} WebSocket 传输 · 点击切回 SSE 流式${keyHint}`
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, h(
        'button',
        {
          type: 'button',
          className: 'dsh-codex-ws-btn',
          'data-mode': state.transport === 'sse' ? 'sse' : 'websocket',
          'data-pending': pending ? 'true' : 'false',
          'data-error': error ? 'true' : 'false',
          title,
          disabled: pending,
          'aria-pressed': state.transport !== 'sse',
          onClick: () => toggle('transport'),
        },
        ICONS[mode],
        error ? '!' : mode === 'ws' ? 'WS' : 'SSE',
      ), h('button', {
        type: 'button',
        className: 'dsh-codex-ws-btn',
        'data-mode': state.fast === true ? 'websocket' : 'sse',
        'data-pending': pending ? 'true' : 'false',
        'data-error': error ? 'true' : 'false',
        'aria-pressed': state.fast === true,
        'aria-label': 'Fast 模式',
        disabled: pending,
        title: `Fast 模式${state.fast === true ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}：优先处理（service_tier=priority），可能额外计费，需中转站支持。全局生效，下一次请求使用；SSE 下使用插件 Responses 接口。`,
        onClick: () => toggle('fast'),
      }, ICONS.ws, 'Fast'))
    }

    return {
      inject: ['slots', 'sessions'],
      apply(ctx) {
        registerToggle(ctx, TransportToggle)
      },
    }
  },
})
