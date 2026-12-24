import { createProviderStore, registerViews, sessionDirectory, STATE_ROUTE, type CardProps, type MenuProps, type StatusProps } from './adapter.ts'
import { createPersistentControls, modelSeats, modeKey, persistentStyles, type ModelSeat } from './persistent.ts'
import { registerProgress } from './progress.ts'
import { allowsPersistent, allowsVideo, CACHE_TTLS, FAST_MODES, TRANSPORTS, isVideoRead, record, validId,
  type ActiveTransport, type PreferencePatch, type VideoRead } from '../shared/contracts.ts'
import { videoBadgeStyle, videoCheckbox } from './video-setting.ts'
import { registerVideoSubmit } from './video-submit.ts'
import { registerVideoAttachments } from './video-attachments.ts'
import { timeLabel } from './video-card.ts'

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
.dsh-codex-ws .choices > div { min-width:0 }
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
.dsh-codex-ws button:disabled { cursor:not-allowed; opacity:.6 }
.dsh-codex-ws[aria-busy=true] button:disabled { cursor:wait }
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
    const controls = createPersistentControls(React, chinese, (node, target) => require('react-dom').createPortal(node, target))

    // The provider-card seat is outside the form. Portal into this row's native
    // fold body, so DSH owns folding, keyboard handling and editor lifetime.
    function AdvancedMount({ children, renderModel }: {
      children?: import('react').ReactNode; renderModel?: (seat: ModelSeat) => import('react').ReactNode
    }) {
      const anchor = React.useRef<HTMLSpanElement>(null)
      const [target, setTarget] = useState<HTMLElement | null>(null)
      const [seats, setSeats] = useState<ModelSeat[]>([])
      const enabled = !!renderModel
      React.useLayoutEffect(() => {
        const row = anchor.current?.closest('li')
        if (!row) return
        const locate = () => {
          // Current DSH uses FoldSection; 0.2.2 uses details. The endpoint is a
          // direct field, unlike model-name inputs nested inside the model list.
          const bodies = row.querySelectorAll<HTMLElement>('section[aria-label] > div[id], details > div')
          const body = Array.from(bodies).find(node => node.querySelector(':scope > div > input[type="text"][aria-label]'))
          setTarget(body ?? null)
          const next = enabled ? modelSeats(row) : []
          setSeats(previous => previous.length === next.length && previous.every((seat, i) =>
            seat.target === next[i].target && seat.inputs === next[i].inputs && seat.key === next[i].key && seat.disabled === next[i].disabled) ? previous : next)
        }
        locate()
        const observer = new MutationObserver(locate)
        observer.observe(row, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-expanded', 'value', 'disabled'] })
        row.addEventListener('input', locate)
        return () => { observer.disconnect(); row.removeEventListener('input', locate) }
      }, [enabled])
      return h(React.Fragment, null, h('span', { ref: anchor, hidden: true }),
        target && require('react-dom').createPortal(children, target),
        enabled && h('style', null, persistentStyles),
        renderModel && seats.map(seat => require('react-dom').createPortal(renderModel(seat), seat.target, seat.key)))
    }

    function ProviderCard({ provider, configured }: CardProps) {
      const row = useProviders().find(item => item.provider === provider.provider)
      const [pending, setPending] = useState(false)
      const [error, setError] = useState('')
      const [errorModel, setErrorModel] = useState('')
      if (!configured || !row) return null
      const zh = chinese()
      const save = async (patch: PreferencePatch) => {
        if (pending) return
        setPending(true)
        setError('')
        setErrorModel('model' in patch ? patch.model : '')
        try { await store.save(provider.provider, patch) }
        catch (err) {
          setError(err instanceof Error && err.message === 'Model unavailable'
            ? (zh ? '请先保存模型并开启 Codex 模式。' : 'Save the model and enable Codex mode first.')
            : (zh ? '保存失败，请重试。' : 'Could not save. Please retry.'))
        }
        finally { setPending(false) }
      }
      const renderModel = ({ model, disabled, inputs }: ModelSeat) => {
        const checked = allowsPersistent(row, model)
        const video = allowsVideo(row, model)
        return h(React.Fragment, null,
          inputs && require('react-dom').createPortal(videoCheckbox(React, inputs, zh, video, pending || disabled,
            () => save({ model, allowVideo: !video })), inputs),
          h(controls.ModelSwitch, { checked, disabled: pending || disabled,
            change: () => save({ model, allowPersistent: !checked }), error: errorModel === model ? error : undefined }))
      }
      const group = <T extends string>(label: string, options: readonly T[], names: Record<T, string>,
        selected: T, change: (value: T) => void, disabled = false) =>
        h('div', { role: 'group', 'aria-label': label },
          h('span', { className: 'label' }, label),
          h('div', { className: 'options' }, options.map(value =>
            h('button', {
              key: value, type: 'button', 'aria-pressed': !disabled && selected === value, disabled: pending || disabled,
              onClick: () => { if (selected !== value) change(value) },
            }, names[value]))))
      const name = zh ? 'Codex 模式' : 'Codex mode'
      const thresholds = { off: 0, '65': 65, '80': 80 } as const
      const hint = (text: string) => h('div', { style: { alignSelf: 'center', color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, text)
      return h(AdvancedMount, { renderModel: row.enabled ? renderModel : undefined }, h('div', { className: 'dsh-codex-ws', 'aria-busy': pending },
        h('style', null, styles),
        h('button', { className: 'mode', type: 'button', role: 'switch', 'aria-label': name,
          'aria-checked': row.enabled, disabled: pending, onClick: () => save({ enabled: !row.enabled }) },
          name,
          h('span', { className: 'track', 'aria-hidden': true })),
        row.enabled && h('div', { className: 'choices' },
          group(zh ? '传输方式' : 'Transport', TRANSPORTS, {
            auto: zh ? 'WS 优先' : 'WS first', websocket: 'WebSocket', sse: 'SSE',
          }, row.transport, transport => save({ transport })),
          row.transport !== 'sse' && group(zh ? '实时追加指令' : 'Mid-turn steering', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.steering ? 'on' : 'off', value => save({ steering: value === 'on' })),
          row.transport !== 'sse' && row.steering && hint(zh
            ? '通过 WebSocket 将追加的纯文本直接发给正在生成的模型。排队消息仍在下一轮发送。'
            : 'Send text guidance to the active WebSocket response. Queued messages still wait for the next turn.'),
          group(zh ? '加速模式' : 'Speed', FAST_MODES, {
            disabled: zh ? '禁用' : 'Off', fast: 'Fast', ultrafast: 'Ultrafast',
          }, row.fast, fast => save({ fast })),
          group(zh ? '远程压缩' : 'Remote compaction', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.remoteCompact ? 'on' : 'off', value => save({ remoteCompact: value === 'on' })),
          group(zh ? '提示缓存时长' : 'Prompt cache duration', CACHE_TTLS, {
            default: zh ? '默认' : 'Default', '30m': zh ? '30 分钟' : '30 min', '12h': zh ? '12 小时' : '12 hr',
          }, row.cacheTtl ?? 'default', cacheTtl => save({ cacheTtl }), row.cacheDisabled),
          row.remoteCompact && group(zh ? '轮末自动压缩' : 'Post-turn compaction', ['off', '65', '80'] as const, {
            off: zh ? '禁用' : 'Off', '65': '65%', '80': '80%',
          }, row.postTurnCompactPercent === 65 ? '65' : row.postTurnCompactPercent === 80 ? '80' : 'off',
          value => save({ postTurnCompactPercent: thresholds[value] })),
          row.remoteCompact && hint(
            zh ? '回复结束且会话空闲时，若上下文占用达到所选比例，自动发起远程压缩。'
              : 'When a reply finishes and the session is idle, compact remotely if context usage reaches this threshold.'),
          row.remoteCompact && group(zh ? '异步预压缩' : 'Async compaction', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.asyncCompact ? 'on' : 'off', value => save({ asyncCompact: value === 'on' })),
          row.remoteCompact && hint(zh ? '上下文达到 65% 时，在生成期间预先压缩。未采用的结果也可能计费。'
            : 'Prepare a checkpoint during generation at 65% context usage. Unused results may still be billed.')),
        error && !errorModel && h('div', { role: 'alert' }, error)))
    }

    function LiveStatus({ query, fixed, modes, video }: { query: string; fixed?: ActiveTransport; modes: boolean; video: boolean }) {
      const [active, setActive] = useState<ActiveTransport>(fixed ?? 'websocket')
      const [read, setRead] = useState<VideoRead | null>(null)
      const persistent = controls.useMode(query)
      useEffect(() => {
        const stream = new EventSource(STATE_ROUTE + '?' + query + (modes ? '&persistent=1' : '') + (video ? '&video=1' : ''))
        setRead(null)
        stream.addEventListener('video', event => {
          try {
            const value: unknown = JSON.parse(event.data)
            setRead(isVideoRead(value) ? value : null)
          } catch { setRead(null) }
        })
        if (modes) stream.addEventListener('persistent', event => controls.update(query, event.data === 'true'))
        stream.onmessage = ({ data }) => {
          if (data === 'websocket' || data === 'sse') setActive(data)
        }
        stream.onerror = () => {
          setRead(null)
          if (stream.readyState === EventSource.CLOSED) void store.refresh()
        }
        return () => { stream.close(); controls.update(query) }
      }, [query, modes, video, fixed])
      return h(React.Fragment, null, h(Badge, { active: fixed ?? active, auto: !fixed, persistent }),
        read && h('span', { role: 'status', className: 'cw-video-reads', title: read.name },
          (chinese() ? '正在查看视频 ' : 'Reading video ') + timeLabel(read.start) + ' – ' + timeLabel(read.end)),
        persistent && h('style', null, `
          [data-composer-card]:has(.cw-persistent-on) button[aria-haspopup="menu"] > span:has(> [data-model-id][data-provider-id]) + span:not(:has(*)) { display:none }
        `))
    }

    function Badge({ active, auto, persistent }: { active: ActiveTransport; auto?: boolean; persistent?: boolean }) {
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
      }, label, persistent && h(controls.Caption))
    }

    const empty = () => null
    const noopSubscribe = () => () => {}
    function useSelected({ sessionId, directory }: StatusProps) {
      const providers = useSyncExternalStore(sessionId ? store.subscribe : noopSubscribe, store.getSnapshot)
      const snapshot = useSyncExternalStore(directory?.subscribe ?? noopSubscribe, directory?.getSnapshot ?? empty)
      const { provider, model } = record(record(snapshot).current)
      const choice = sessionId && validId(provider) && validId(model) ? { sessionId, provider, model } : undefined
      const row = providers.find(item => item.provider === provider && item.enabled)
      const allowPersistent = !!choice && allowsPersistent(row, choice.model)
      return { row, choice, snapshot, allowPersistent }
    }

    function TransportStatus(props: StatusProps) {
      const { row, choice, snapshot, allowPersistent } = useSelected(props)
      if (!choice || !row) return null
      const fixed = row.transport !== 'auto' ? row.transport : undefined
      const video = allowsVideo(row, choice.model)
      const query = modeKey(choice)
      return h(React.Fragment, null,
        fixed && !allowPersistent && !video ? h(Badge, { active: fixed })
          : h(LiveStatus, { key: query, query, modes: allowPersistent, video, fixed }),
        h('style', null, videoBadgeStyle([row])),
        h(controls.ThemeBridge, { key: 'panel:' + query, choice, snapshot, allowPersistent, selectEffort: props.selectEffort, locked: false }))
    }

    function ModelOption(props: MenuProps) {
      const { locked, reportFailure, selectEffort } = props
      const { row, choice, snapshot, allowPersistent } = useSelected(props)
      if (!choice || !row) return null
      return h(controls.Option, { key: JSON.stringify(choice), choice, locked, reportFailure, snapshot, selectEffort, allowPersistent })
    }

    return {
      inject: ['slots', 'remote', 'remote.workspaceFiles', 'modelDirectories', 'conversation', 'sessions'],
      apply(ctx) {
        registerVideoSubmit(ctx, chinese, store.getSnapshot)
        registerVideoAttachments(ctx, React, (node, target, key) => require('react-dom').createPortal(node, target, key),
          chinese, sessionId => !!useSelected(sessionDirectory(ctx, sessionId)).row)
        registerViews(ctx, ProviderCard, TransportStatus, ModelOption, store.refresh)
        registerProgress(ctx.slots, React, chinese, function useRemoteEnabled(sessionId) {
          const { row } = useSelected(sessionDirectory(ctx, sessionId))
          return row?.remoteCompact ? row.provider : undefined
        })
      },
    }
  },
})
