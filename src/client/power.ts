import type { ChangeEvent, KeyboardEvent, PointerEvent } from 'react'
import { isRecord, record, validId } from '../shared/contracts.ts'
import { selectPersistent, type MenuProps } from './adapter.ts'
import { powerStyle } from './power-style.ts'

export type Choice = { provider: string; model: string; sessionId: string }
export interface PowerProps extends Pick<MenuProps, 'locked' | 'selectEffort'> {
  choice: Choice
  snapshot: unknown
  active?: boolean
  reportFailure?: (message: string) => void
  openModels?: () => void
}

const zhLevels: Record<string, string> = { off: '关闭', none: '无', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' }

// The slider reflects the provider’s catalog order. The reset action, not a fabricated
// extra stop, represents an unspecified provider default.
function readSelection(snapshot: unknown, choice: Choice, zh: boolean) {
  const state = record(snapshot)
  const current = record(state.current)
  const group = Array.isArray(state.groups) && state.groups.find(g => record(g).id === choice.provider)
  const models = record(group).models
  const model = record(Array.isArray(models) && models.find(m => record(m).id === choice.model))
  const name = validId(model.name) ? model.name : choice.model
  const reasoning = record(model.reasoning)
  const levels = (Array.isArray(reasoning.efforts) ? reasoning.efforts : []).flatMap(e => {
    if (!isRecord(e) || !validId(e.id)) return []
    const label = zh && Object.hasOwn(zhLevels, e.id) ? zhLevels[e.id] : validId(e.name) ? e.name : e.id
    return [{ id: e.id, label }]
  })
  const standard = validId(reasoning.defaultEffort) ? reasoning.defaultEffort : undefined
  const id = current.reasoningEffort ?? standard
  return { name, levels, standard, index: levels.findIndex(level => level.id === id),
    busy: !!state.pending || state.status === 'selecting' || state.routable === false }
}

// Preserve custom display names. Only humanize mechanical GPT slugs, never infer support.
function shortName(name: string) {
  return /^gpt-\d/i.test(name) ? name.slice(4).replace(/-([a-z\d])/gi, (_, ch: string) => ' ' + ch.toUpperCase()) : name
}

function position(index: number, count: number) {
  if (count <= 1) return '50%'
  return `calc(13px + (100% - 26px) * ${index / (count - 1)})`
}

// Native DSH places the options slot next to its own Model and Effort rows. Only
// fold that known pair, never a third-party list. Keep the real model navigation.
function nativePicker(root: HTMLElement) {
  const menu = root.closest<HTMLElement>('[role="menu"]')
  const label = menu?.querySelector(':scope > button[role="menuitem"] [data-provider-id][data-model-id]')
  const button = label?.closest('button')
  if (!menu || !button) return
  return { menu, button }
}

// Host arrow navigation enumerates even visually folded rows. Skip those rows and
// let the range handle its own keys; Escape and other menu shortcuts remain native.
function navigate(menu: HTMLElement) {
  const trigger = menu.id ? document.querySelector<HTMLElement>(`button[aria-controls="${CSS.escape(menu.id)}"]`) : null
  const handle = (event: globalThis.KeyboardEvent) => {
    if (event.isComposing || event.defaultPrevented || event.target instanceof HTMLInputElement) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && !(event.key === 'Tab' && !event.shiftKey && event.target === trigger)) return
    const rows = [...menu.querySelectorAll<HTMLElement>('button[role],input[type="range"]')]
      .filter(item => !item.matches(':disabled') && item.getClientRects().length)
    if (!rows.length) return
    event.preventDefault()
    event.stopPropagation()
    const index = rows.findIndex(item => item === document.activeElement)
    const next = event.key === 'ArrowUp' ? (index < 0 ? rows.length - 1 : index - 1) : index + 1
    rows[(next + rows.length) % rows.length].focus()
  }
  menu.addEventListener('keydown', handle)
  trigger?.addEventListener('keydown', handle)
  return () => { menu.removeEventListener('keydown', handle); trigger?.removeEventListener('keydown', handle) }
}

// Stable, staggered trajectories: no timer, canvas or rerender per animation frame.
const stars = Array.from({ length: 34 }, (_, i) => ({
  left: `${(i * .618034 % 1) * 102 - 8 + Math.sin(i * 4) * 3}%`, top: `${(i * i * 13 + i * 19) % 85 + 5}%`,
  '--size': `${1 + i * 7 % 13 / 10}px`, '--speed': `${4.2 + i * 17 % 44 / 10}s`,
  '--offset': `-${1 + (i * 31 % 83) / 10}s`, '--dx': `${10 + i * 29 % 37}px`, '--dy': `${i * 19 % 11 - 5}px`,
}))

export function createPowerPanel(React: typeof import('react'), chinese: () => boolean) {
  const { createElement: h, useState, useLayoutEffect, useRef } = React
  const icon = (path: string, size: number, width = 1.85) => h('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: width,
    strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  }, h('path', { d: path }))

  return function PowerPanel({ choice, snapshot, active, locked, selectEffort, reportFailure, openModels }: PowerProps) {
    const zh = chinese()
    const { name, levels, index, standard, busy } = readSelection(snapshot, choice, zh)
    const root = useRef<HTMLDivElement>(null)
    const resumeFocus = useRef<HTMLElement | null>(null)
    const [native, setNative] = useState<HTMLButtonElement>()
    const [pending, setPending] = useState(false)
    const [preview, setPreview] = useState<number>()
    const [error, setError] = useState('')
    const dragging = useRef(false)
    useLayoutEffect(() => {
      const picker = root.current && !openModels && nativePicker(root.current)
      if (!picker) return
      setNative(picker.button)
      return navigate(picker.menu)
    }, [openModels])
    const blocked = busy || locked || pending || active === undefined
    useLayoutEffect(() => {
      if (blocked || !resumeFocus.current) return
      if (root.current === document.activeElement) resumeFocus.current.focus({ preventScroll: true })
      resumeFocus.current = null
    }, [blocked])
    const shown = preview ?? index
    const count = levels.length
    const label = active ? 'Persistent' : levels[shown]?.label ?? (zh ? '默认' : 'Default')
    const reset = zh ? '恢复默认推理等级' : 'Reset to default effort'
    const mode = active ? (zh ? '退出持续推理' : 'Turn off Persistent') : (zh ? '开启持续推理' : 'Turn on Persistent')
    const effort = zh ? '推理等级' : 'Reasoning effort'
    const change = async (action: () => Promise<void>) => {
      if (blocked) return
      // DSH dismisses the picker on blur. Park focus inside it before disabling a
      // focused slider for the asynchronous host selection. Never steal focus back.
      const focused = document.activeElement
      if (focused instanceof HTMLElement && root.current?.contains(focused)) {
        resumeFocus.current = focused
        root.current.focus({ preventScroll: true })
      }
      setError('')
      setPending(true)
      try { await action() }
      catch {
        const message = zh ? '无法切换，请检查模型设置。' : 'Could not switch. Check model settings.'
        if (reportFailure) reportFailure(message)
        else setError(message)
      } finally { setPending(false); setPreview(undefined) }
    }
    const setPersistent = (enabled: boolean) => selectPersistent(choice.sessionId, choice.provider, choice.model, enabled)
    const choose = async (id?: string) => {
      if (!selectEffort) return
      const result = await selectEffort({ provider: choice.provider, model: choice.model, ...(id ? { reasoningEffort: id } : {}) })
      if (!result?.ok) throw Error(result?.error?.message ?? 'Selection failed')
    }
    const restore = () => change(async () => {
      if (active) await setPersistent(false)
      if (levels[index]?.id !== standard) await choose(standard)
    })
    const commit = (next: number) => {
      if (blocked || active || index === next || !levels[next]) { setPreview(undefined); return }
      setPreview(next)
      void change(() => choose(levels[next].id))
    }
    const slide = (e: ChangeEvent<HTMLInputElement>) => {
      const value = e.currentTarget.valueAsNumber
      if (dragging.current) setPreview(value)
      else commit(value)
    }
    const release = (e: PointerEvent<HTMLInputElement>) => {
      if (!dragging.current) return
      dragging.current = false
      commit(e.currentTarget.valueAsNumber)
    }
    const cancel = () => { dragging.current = false; setPreview(undefined) }
    const open = openModels ?? (native ? () => native.click() : undefined)
    const title = zh ? `切换模型：${name}` : `Change model: ${name}`
    const disabled = blocked || active || !selectEffort || !count || (count === 1 && index === 0)
    const slider = h('div', { className: 'cw-rail', 'data-paused': active || !count || undefined,
      style: { '--cw-pos': position(Math.max(0, shown), count) } },
      shown >= 0 && h('div', { className: 'cw-fill' }),
      levels.map(({ id }, i) => h('span', { key: id, className: 'cw-point', 'data-lit': i < shown || undefined,
        style: { left: position(i, count) } })),
      shown >= 0 && h('span', { className: 'cw-knob' }),
      h('span', { className: 'cw-sky', 'aria-hidden': true }, active && stars.map((style, key) =>
        h('span', { key, className: 'cw-star', style }))),
      h('input', { type: 'range', min: 0, max: Math.max(count - 1, 0), step: 1, disabled,
        value: Math.max(0, shown), 'aria-label': effort, 'aria-valuetext': label, onChange: slide,
        onPointerDown: (event: PointerEvent<HTMLInputElement>) => {
          if (event.button !== 0 || disabled) return
          dragging.current = true
          event.currentTarget.setPointerCapture(event.pointerId)
        },
        onPointerUp: release, onPointerCancel: cancel, onLostPointerCapture: () => { if (dragging.current) cancel() },
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) event.stopPropagation()
        },
      }))

    return h('div', { className: 'cw-power', ref: root, tabIndex: -1, role: 'group', 'aria-label': effort, 'aria-busy': pending,
      'data-infinite': active || undefined,
      'data-surface': openModels ? 'effort' : native ? 'native' : 'inline', 'data-efforts': count ? '' : undefined,
    },
    h('style', null, powerStyle),
    h('div', { className: 'cw-title', 'aria-live': 'polite', title: label }, label),
    h(open ? 'button' : 'div', { className: 'cw-model', title: name,
      ...(open ? { type: 'button', role: 'menuitem', 'aria-label': title, disabled: locked || pending, onClick: open } : {}),
    }, h('span', null, shortName(name)), open && icon('M9 5l7 7-7 7', 10, 2.5)),
    h('button', { className: 'cw-reset', type: 'button', role: 'menuitem', title: reset, 'aria-label': reset,
      disabled: blocked || (!active && levels[index]?.id === standard), onClick: restore,
    }, icon('M3.5 4.5v6h6 M4 10a8.5 8.5 0 1 1 1.5 7.4', 16)),
    h('div', { className: 'cw-row' }, slider,
      h('button', { className: 'cw-infinity', type: 'button', role: 'switch', 'aria-label': 'Persistent', title: mode,
        'aria-checked': active === true, disabled: blocked, onClick: () => change(() => setPersistent(!active)),
      }, icon('M12 12c-2.2-2.7-3.5-4.4-5.9-4.4a4.4 4.4 0 1 0 0 8.8c4.2 0 7.6-8.8 11.8-8.8a4.4 4.4 0 1 1 0 8.8c-2.4 0-3.7-1.7-5.9-4.4Z', 17, 1.6))),
    error && h('div', { className: 'cw-error', role: 'alert' }, error))
  }
}
