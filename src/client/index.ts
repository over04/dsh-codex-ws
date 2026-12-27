import { createProviderStore, registerViews, sessionDirectory, STATE_ROUTE, type CardProps, type MenuProps, type StatusProps } from './adapter.ts'
import { createPersistentControls, modelSeats, modeKey, persistentStyles, type ModelSeat } from './persistent.ts'
import { createPresetControl, presetStyles } from './model-preset.ts'
import { registerProgress } from './progress.ts'
import { allowsPersistent, allowsVideo, CACHE_TTLS, FAST_MODES, TRANSPORTS, isVideoRead, modelPreset, record, validId,
  type ActiveTransport, type PreferencePatch, type VideoRead } from '../shared/contracts.ts'
import { videoBadgeStyle, videoCheckbox } from './video-setting.ts'
import { registerVideoSubmit } from './video-submit.ts'
import { registerSteeringBridge } from './steering.ts'
import { registerVideoAttachments } from './video-attachments.ts'
import { timeLabel } from './video-card.ts'

const styles = `
.dsh-codex-ws {
  display:grid; grid-column:1 / -1; gap:12px; min-width:0;
  padding-top:12px; border-top:0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-interactive-bg-hover));
  font-size:13px; line-height:20px; color:var(--dsw-alias-label-primary); container-type:inline-size;
}
/* Stay in sync with an unsaved protocol change in the same editor. */
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-ws { display:none }
.dsh-codex-ws .bar { display:flex; align-items:center; gap:8px; min-height:28px }
.dsh-codex-ws .title { flex:1; min-width:0; font-size:13px; line-height:20px; font-weight:500; color:var(--dsw-alias-label-primary) }
.dsh-codex-ws .switch {
  box-sizing:border-box; position:relative; flex:0 0 auto; width:36px; height:20px; padding:2px;
  border:0; border-radius:999px; corner-shape:round;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); cursor:pointer;
}
.dsh-codex-ws .switch[aria-checked=true] {
  background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill));
}
.dsh-codex-ws .switch::before {
  content:""; display:block; width:16px; height:16px; border-radius:50%; corner-shape:round;
  background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground));
  transition:transform 120ms ease;
}
.dsh-codex-ws .switch[aria-checked=true]::before {
  background:var(--dsw-alias-label-primary-foreground); transform:translateX(16px);
}
.dsh-codex-ws .choices { display:grid; grid-template-columns:1fr 1fr; gap:12px 16px }
.dsh-codex-ws .choices > div { min-width:0 }
.dsh-codex-ws .label {
  display:block; font-size:12px; line-height:18px; font-weight:500;
  color:var(--dsw-alias-label-secondary); margin-bottom:6px;
}
.dsh-codex-ws .head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px }
.dsh-codex-ws .head .label { margin-bottom:0 }
.dsh-codex-ws .reset {
  box-sizing:border-box; display:inline-flex; align-items:center; flex:none; height:20px; padding:0 6px;
  border:0; border-radius:var(--dsw-radius-sm, 6px); background:transparent;
  color:var(--dsw-alias-label-tertiary); font:inherit; font-size:12px; line-height:18px; cursor:pointer;
}
.dsh-codex-ws .reset:disabled { opacity:.4; cursor:default }
.dsh-codex-ws .options {
  display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0, 1fr); gap:2px; padding:3px;
  border-radius:var(--dsw-radius-md, 10px);
  background:var(--dsw-alias-interactive-bg-hover);
}
.dsh-codex-ws .options button {
  box-sizing:border-box; min-height:28px; padding:0 8px; border:0;
  border-radius:var(--dsw-radius-sm, 7px); background:transparent;
  font:inherit; font-size:12px; line-height:18px; font-weight:500;
  color:var(--dsw-alias-label-secondary); cursor:pointer; white-space:nowrap;
  transition:color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}
@media (hover: hover) {
  .dsh-codex-ws .reset:hover:not(:disabled) {
    background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-secondary);
  }
  .dsh-codex-ws .options button:hover:not(:disabled) { color:var(--dsw-alias-label-primary) }
}
.dsh-codex-ws .options button[aria-pressed=true] {
  background:var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-layer-3, #fff));
  color:var(--dsw-alias-label-primary);
  box-shadow:var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, .08));
}
.dsh-codex-ws button:disabled { cursor:default; opacity:.45 }
.dsh-codex-ws[aria-busy=true] button:disabled { cursor:wait }
.dsh-codex-ws button:focus-visible {
  outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset:1px;
}
.dsh-codex-ws .field { position:relative; display:flex; align-items:center }
.dsh-codex-ws .input {
  box-sizing:border-box; width:100%; height:34px; padding:0 28px 0 10px;
  border:0.5px solid var(--dsw-alias-border-l4, var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)));
  border-radius:var(--dsw-radius-md, 10px); font:inherit; font-size:13px; line-height:20px;
  background:var(--dsw-alias-bg-layer-1, transparent); color:var(--dsw-alias-label-primary);
}
.dsh-codex-ws .input:focus { outline:none; border-color:var(--dsw-alias-state-business-primary) }
.dsh-codex-ws .input[aria-invalid=true] { border-color:var(--dsw-alias-state-error-primary) }
.dsh-codex-ws .input::placeholder { color:var(--dsw-alias-label-tertiary) }
.dsh-codex-ws .input:disabled { opacity:.6; cursor:default }
.dsh-codex-ws .unit {
  position:absolute; inset-inline-end:10px; pointer-events:none;
  font-size:12px; color:var(--dsw-alias-label-tertiary);
}
.dsh-codex-ws [role=alert] { font-size:12px; line-height:18px; color:var(--dsw-alias-state-error-primary) }
.dsh-codex-ws .invalid { margin-top:4px }
@media (pointer: coarse) {
  .dsh-codex-ws .input { font-size:16px }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-codex-ws .switch::before, .dsh-codex-ws .options button { transition:none }
}
@container (max-width: 510px) {
  .dsh-codex-ws .choices { grid-template-columns:1fr; gap:10px }
  .dsh-codex-ws .options button { min-height:34px }
  .dsh-codex-ws .input { height:40px }
  .dsh-codex-ws .reset { min-height:28px; padding:0 8px }
}
@container (max-width: 255px) {
  .dsh-codex-ws .options button { white-space:normal; padding:3px; overflow-wrap:anywhere }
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
    const PresetControl = createPresetControl(React)

    // The provider-card seat is outside the form. Portal into this row's native
    // fold body, so DSH owns folding, keyboard handling and editor lifetime.
    function AdvancedMount({ children, renderModel, onClose }: {
      children?: import('react').ReactNode; renderModel?: (seat: ModelSeat) => import('react').ReactNode; onClose?: () => void
    }) {
      const anchor = React.useRef<HTMLSpanElement>(null)
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      const [target, setTarget] = useState<HTMLElement | null>(null)
      const [seats, setSeats] = useState<ModelSeat[]>([])
      const enabled = !!renderModel
      React.useLayoutEffect(() => {
        const row = anchor.current?.closest('li')
        if (!row) return
        const hadTarget = { current: false }
        const locate = () => {
          // Current DSH uses FoldSection; 0.2.2 uses details. The endpoint is a
          // direct field, unlike model-name inputs nested inside the model list.
          const bodies = row.querySelectorAll<HTMLElement>('section[aria-label] > div[id], details > div')
          const body = Array.from(bodies).find(node => node.querySelector(':scope > div > input[type="text"][aria-label]')) ?? null
          if (hadTarget.current && !body) closeRef.current?.()
          hadTarget.current = !!body
          setTarget(body)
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
        enabled && h('style', null, persistentStyles + presetStyles),
        renderModel && seats.map(seat => require('react-dom').createPortal(renderModel(seat), seat.target, seat.key)))
    }

    function ProviderCard({ provider, configured }: CardProps) {
      const row = useProviders().find(item => item.provider === provider.provider)
      const [pending, setPending] = useState(false)
      const [error, setError] = useState('')
      const [errorModel, setErrorModel] = useState('')
      const [postTurnDraft, setPostTurnDraft] = useState<string | null>(null)
      const [postTurnError, setPostTurnError] = useState('')
      const [asyncDraft, setAsyncDraft] = useState<string | null>(null)
      const [asyncError, setAsyncError] = useState('')
      if (!configured || !row) return null
      const zh = chinese()
      const clearLocal = () => {
        setPostTurnDraft(null); setPostTurnError('')
        setAsyncDraft(null); setAsyncError('')
        setError(''); setErrorModel('')
      }
      const postTurnVisible = row.remoteCompact && !!row.postTurnCompactPercent
      const asyncVisible = row.remoteCompact && !!row.asyncCompact
      const hasDraft = (postTurnVisible && postTurnDraft !== null) || (asyncVisible && asyncDraft !== null)
      const keepClick = (event: { preventDefault(): void }) => { if (hasDraft) event.preventDefault() }
      const defaultPercent = 65
      const parsePercent = (draft: string, report: (message: string) => void) => {
        const value = draft.trim() || String(defaultPercent)
        const number = Number(value)
        const valid = /^\d+$/.test(value) && number >= 1 && number <= 100
        report(valid ? '' : zh ? '请输入 1–100 的整数。' : 'Enter an integer from 1 to 100.')
        return valid ? number : undefined
      }
      const save = async (patch: PreferencePatch) => {
        if (pending) return
        const next = { ...patch }
        const hideFields = !('model' in next) && (next.enabled === false || next.remoteCompact === false)
        // keepClick prevents blur from disabling the clicked button. Commit valid edits
        // together with that button's change, without overriding an explicit reset or disable.
        if (!('model' in next) && !hideFields && row.enabled) {
          if (postTurnVisible && postTurnDraft !== null && next.postTurnCompactPercent === undefined) {
            next.postTurnCompactPercent = parsePercent(postTurnDraft, setPostTurnError)
          }
          if (asyncVisible && asyncDraft !== null && next.asyncCompact !== false && next.asyncCompactPercent === undefined) {
            next.asyncCompactPercent = parsePercent(asyncDraft, setAsyncError)
          }
        }
        setPending(true)
        setError('')
        setErrorModel('model' in next ? next.model : '')
        try {
          await store.save(provider.provider, next)
          if ('model' in next) return
          if (hideFields || next.postTurnCompactPercent !== undefined) { setPostTurnDraft(null); setPostTurnError('') }
          if (hideFields || next.asyncCompact === false || next.asyncCompactPercent !== undefined) { setAsyncDraft(null); setAsyncError('') }
        } catch (err) {
          setError(err instanceof Error && err.message === 'Model unavailable'
            ? (zh ? '请先保存模型并开启 Codex 模式。' : 'Save the model and enable Codex mode first.')
            : (zh ? '保存失败，请重试。' : 'Could not save. Please retry.'))
        } finally { setPending(false) }
      }
      const renderModel = ({ model, disabled, inputs }: ModelSeat) => {
        const checked = allowsPersistent(row, model)
        const video = allowsVideo(row, model)
        return h(React.Fragment, null,
          inputs && require('react-dom').createPortal(videoCheckbox(React, inputs, zh, video, pending || disabled,
            () => save({ model, allowVideo: !video })), inputs),
          h(PresetControl, { zh, value: modelPreset(row, model), disabled: pending || disabled,
            change: preset => save({ model, modelPreset: preset }) }),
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
              onMouseDown: keepClick,
              onClick: () => { if (selected !== value) change(value) },
            }, names[value]))))
      const percentField = (label: string, saved: number | undefined, draft: string | null, setDraft: (v: string | null) => void,
        fieldError: string, setFieldError: (v: string) => void,
        commit: (value: number) => void) => {
        const effective = saved ?? defaultPercent
        const value = draft ?? String(effective)
        const atDefault = effective === defaultPercent && (draft === null || draft.trim() === String(defaultPercent))
        const submit = (reset = false) => {
          if (pending || (!reset && draft === null)) return
          const parsed = parsePercent(reset ? '' : draft ?? '', setFieldError)
          if (parsed === undefined) return
          if (effective === parsed) setDraft(null)
          else commit(parsed)
        }
        return h('div', { role: 'group', 'aria-label': label },
          h('div', { className: 'head' },
            h('span', { className: 'label' }, label),
            h('button', {
              className: 'reset', type: 'button', disabled: pending || atDefault,
              'aria-label': zh ? `恢复默认${label}` : `Reset ${label}`,
              onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(),
              onClick: () => submit(true),
            }, zh ? '恢复默认' : 'Reset')),
          h('div', { className: 'field' },
            h('input', {
              className: 'input', type: 'text', inputMode: 'numeric', 'aria-label': label,
              ...(fieldError ? { 'aria-invalid': true } : {}),
              placeholder: String(defaultPercent), value, disabled: pending,
              onChange: (event: { target: { value: string } }) => {
                setFieldError('')
                setDraft(event.target.value)
              },
              onBlur: () => { void submit() },
              onKeyDown: (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
                if (event.key === 'Enter') { event.preventDefault(); void submit() }
                else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(null); setFieldError('') }
              },
            }),
            h('span', { className: 'unit', 'aria-hidden': true }, '%')),
          ...(fieldError ? [h('div', { role: 'alert', className: 'invalid' }, fieldError)] : []))
      }
      const name = zh ? 'Codex 模式' : 'Codex mode'
      const allDefault = !hasDraft && !row.modelPresets &&
        row.transport === 'sse' && !row.steering && row.fast === 'disabled' &&
        row.responsesLite === 'auto' && !row.remoteCompact && (!row.cacheTtl || row.cacheTtl === 'default') &&
        !row.postTurnCompactPercent && !row.asyncCompact && (!row.asyncCompactPercent || row.asyncCompactPercent === defaultPercent)
      const resetAll = () => save({
        transport: 'sse', steering: false, fast: 'disabled', responsesLite: 'auto', remoteCompact: false, resetModelPresets: true,
        cacheTtl: 'default', postTurnCompactPercent: 0, asyncCompact: false, asyncCompactPercent: defaultPercent,
      })
      return h(AdvancedMount, { renderModel: row.enabled ? renderModel : undefined, onClose: clearLocal }, h('div', { className: 'dsh-codex-ws', 'aria-busy': pending },
        h('style', null, styles),
        h('div', { className: 'bar' },
          h('span', { className: 'title' }, name),
          row.enabled && h('button', {
            className: 'reset', type: 'button', disabled: pending || allDefault,
            onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(),
            onClick: () => { void resetAll() },
          }, zh ? '全部恢复默认' : 'Reset all'),
          h('button', { className: 'switch', type: 'button', role: 'switch', 'aria-label': name,
            'aria-checked': row.enabled, disabled: pending, onMouseDown: keepClick,
            onClick: () => save({ enabled: !row.enabled }) })),
        row.enabled && h('div', { className: 'choices' },
          group(zh ? '传输方式' : 'Transport', TRANSPORTS, {
            auto: zh ? 'WS 优先' : 'WS first', websocket: 'WebSocket', sse: 'SSE',
          }, row.transport, transport => save({ transport })),
          row.transport !== 'sse' && group(zh ? '实时追加指令' : 'Mid-turn steering', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.steering ? 'on' : 'off', value => save({ steering: value === 'on' })),
          group(zh ? '加速模式' : 'Speed', FAST_MODES, {
            disabled: zh ? '禁用' : 'Off', fast: 'Fast', ultrafast: 'Ultrafast',
          }, row.fast, fast => save({ fast })),
          group('Responses Lite', ['auto', 'on', 'off'] as const, {
            auto: zh ? '跟随预设' : 'Follow preset', on: zh ? '启用' : 'On', off: zh ? '禁用' : 'Off',
          }, row.responsesLite === 'auto' ? 'auto' : row.responsesLite ? 'on' : 'off',
          value => save({ responsesLite: value === 'auto' ? 'auto' : value === 'on' })),
          group(zh ? '远程压缩' : 'Remote compaction', ['on', 'off'] as const, {
            on: zh ? '启用' : 'On', off: zh ? '禁用' : 'Off',
          }, row.remoteCompact ? 'on' : 'off', value => save({ remoteCompact: value === 'on' })),
          group(zh ? '提示缓存时长' : 'Prompt cache duration', CACHE_TTLS, {
            default: zh ? '默认' : 'Default', '30m': zh ? '30 分钟' : '30 min', '12h': zh ? '12 小时' : '12 hr',
          }, row.cacheTtl ?? 'default', cacheTtl => save({ cacheTtl }), row.cacheDisabled),
          row.remoteCompact && group(zh ? '轮末自动压缩' : 'Post-turn compaction', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.postTurnCompactPercent ? 'on' : 'off', value => save({ postTurnCompactPercent: value === 'on' ? defaultPercent : 0 })),
          postTurnVisible && percentField(
            zh ? '轮末压缩阈值' : 'Post-turn threshold',
            row.postTurnCompactPercent, postTurnDraft, setPostTurnDraft, postTurnError, setPostTurnError,
            postTurnCompactPercent => save({ postTurnCompactPercent }),
          ),
          row.remoteCompact && group(zh ? '异步预压缩' : 'Async compaction', ['off', 'on'] as const, {
            off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On',
          }, row.asyncCompact ? 'on' : 'off', value => save({ asyncCompact: value === 'on' })),
          asyncVisible && percentField(
            zh ? '预压缩阈值' : 'Async threshold',
            row.asyncCompactPercent, asyncDraft, setAsyncDraft, asyncError, setAsyncError,
            asyncCompactPercent => save({ asyncCompactPercent }),
          )),
        error && !errorModel && h('div', { role: 'alert' }, error)))
    }

    function speedLabel(data: unknown) {
      const { firstMs, outputTokens, elapsedMs, generationMs } = record(data)
      const zh = chinese()
      const format = (ms: number) => (ms / 1000).toFixed(2) + (zh ? ' 秒' : ' s')
      const parts = []
      if (typeof firstMs === 'number') parts.push((zh ? '首个输出 ' : 'First output ') + format(firstMs))
      if (typeof outputTokens === 'number' && outputTokens > 0) {
        const rate = (ms: number) => (outputTokens * 1000 / ms).toFixed(1) + ' tok/s'
        if (typeof elapsedMs === 'number' && elapsedMs > 0) parts.push((zh ? '全程平均 ' : 'End to end ') + rate(elapsedMs))
        if (typeof generationMs === 'number' && generationMs > 0) parts.push((zh ? '引擎生成 ' : 'Engine ') + rate(generationMs))
      }
      return parts.join(' · ')
    }

    function LiveStatus({ query, fixed, modes, video }: { query: string; fixed?: ActiveTransport; modes: boolean; video: boolean }) {
      const [active, setActive] = useState<ActiveTransport>(fixed ?? 'websocket')
      const [read, setRead] = useState<VideoRead | null>(null)
      const [notice, setNotice] = useState('')
      const [timing, setTiming] = useState('')
      const persistent = controls.useMode(query)
      useEffect(() => {
        const stream = new EventSource(STATE_ROUTE + '?' + query + '&recovery=1' + (modes ? '&persistent=1' : '') + (video ? '&video=1' : ''))
        setRead(null); setNotice(''); setTiming('')
        stream.addEventListener('recovery', event => {
          try {
            const info = record(JSON.parse(event.data))
            const zh = chinese()
            if (info.kind === 'buffering') setNotice(zh ? '服务端正在缓冲' : 'Server buffering')
            else if (info.kind === 'network') setNotice(zh ? '等待网络恢复' : 'Waiting for network')
            else if (info.kind === 'fallback') setNotice(zh ? '正在切换到 SSE' : 'Switching to SSE')
            else if (info.kind === 'retry' && Number.isInteger(info.attempt) && Number.isInteger(info.limit)) {
              setNotice((zh ? '正在重连 ' : 'Reconnecting ') + info.attempt + '/' + info.limit)
            } else setNotice('')
          } catch { setNotice('') }
        })
        stream.addEventListener('timing', event => {
          try { setTiming(speedLabel(JSON.parse(event.data))) } catch { setTiming('') }
        })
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
          setRead(null); setNotice(''); setTiming('')
          if (stream.readyState === EventSource.CLOSED) void store.refresh()
        }
        return () => { stream.close(); controls.update(query) }
      }, [query, modes, video, fixed])
      return h(React.Fragment, null, h(Badge, { active: fixed ?? active, auto: !fixed, persistent, timing }),
        notice && h('span', { role: 'status', className: 'cw-video-reads' }, notice),
        read && h('span', { role: 'status', className: 'cw-video-reads', title: read.name },
          (chinese() ? '正在查看视频 ' : 'Reading video ') + timeLabel(read.start) + ' – ' + timeLabel(read.end)),
        persistent && h('style', null, `
          [data-composer-card]:has(.cw-persistent-on) button[aria-haspopup="menu"] > span:has(> [data-model-id][data-provider-id]) + span:not(:has(*)) { display:none }
        `))
    }

    function Badge({ active, auto, persistent, timing }: { active: ActiveTransport; auto?: boolean; persistent?: boolean; timing?: string }) {
      const label = active === 'sse' ? 'SSE' : 'WS'
      const title = (active === 'sse' ? 'SSE' : 'WebSocket') +
        (auto ? (chinese() ? ' · WS 优先' : ' · WS first') : '') + (timing ? '\n' + timing : '')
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
        h(LiveStatus, { key: query, query, modes: allowPersistent, video, fixed }),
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
      inject: ['slots', 'remote', 'remote.workspaceFiles', 'modelDirectories', 'conversation', 'sessions', 'typert'],
      apply(ctx) {
        registerVideoSubmit(ctx, chinese, store.getSnapshot)
        registerSteeringBridge(ctx)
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
