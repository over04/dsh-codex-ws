import type { ChangeEvent, KeyboardEvent, PointerEvent } from 'react'
import { isRecord, record, validId } from '../shared/contracts.ts'
import { selectPersistent, type MenuProps } from './adapter.ts'
import { powerStyle } from './power-style.ts'
import { bindSlider, position, type Pull } from './slider.ts'
import { bindThemeMenu } from './theme-bridge.ts'

export type Choice = { provider: string; model: string; sessionId: string }
export interface PowerProps extends Pick<MenuProps, 'locked' | 'selectEffort'> {
  choice: Choice
  snapshot: unknown
  allowPersistent: boolean
  active?: boolean
  reportFailure?: (message: string) => void
  openModels?: () => void
}

const zhLevels: Record<string, string> = { off: '关闭', none: '无', minimal: '极低', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max' }
const infinity = 'M12 12c-2.2-2.7-3.5-4.4-5.9-4.4a4.4 4.4 0 1 0 0 8.8c4.2 0 7.6-8.8 11.8-8.8a4.4 4.4 0 1 1 0 8.8c-2.4 0-3.7-1.7-5.9-4.4Z'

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
  return { name, levels, standard, hasReasoning: isRecord(model.reasoning), index: levels.findIndex(level => level.id === id),
    busy: !!state.pending || state.status === 'selecting' || state.routable === false }
}

// Preserve custom display names. Only humanize mechanical GPT slugs, never infer support.
function shortName(name: string) {
  return /^gpt-\d/i.test(name) ? name.slice(4).replace(/-([a-z\d])/gi, (_, ch: string) => ' ' + ch.toUpperCase()) : name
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

  return function PowerPanel({ choice, snapshot, allowPersistent, active, locked, selectEffort, reportFailure, openModels }: PowerProps) {
    const zh = chinese()
    const { name, levels, index, standard, busy, hasReasoning } = readSelection(snapshot, choice, zh)
    const root = useRef<HTMLDivElement>(null)
    const row = useRef<HTMLDivElement>(null)
    const themeMenu = useRef<ReturnType<typeof bindThemeMenu>>(undefined)
    const resumeFocus = useRef<HTMLElement | null>(null)
    const [native, setNative] = useState<HTMLButtonElement>()
    const [pending, setPending] = useState(false)
    const [preview, setPreview] = useState<number>()
    const [pull, setPull] = useState<Pull>()
    const [engaging, setEngaging] = useState(false)
    const [notice, setNotice] = useState(false)
    const previous = useRef(active)
    useLayoutEffect(() => {
      const entered = active && previous.current === false
      previous.current = active
      setNotice(!!entered)
      if (!entered) return
      const timer = window.setTimeout(() => setNotice(false), 2400)
      return () => window.clearTimeout(timer)
    }, [active])
    const [error, setError] = useState('')
    useLayoutEffect(() => {
      if (!root.current || openModels) return
      const picker = nativePicker(root.current)
      if (!picker) {
        const menu = bindThemeMenu(root.current)
        themeMenu.current = menu
        return () => { menu?.dispose(); themeMenu.current = undefined }
      }
      setNative(picker.button)
      return navigate(picker.menu)
    }, [openModels])
    const blocked = busy || locked || pending || (allowPersistent && active === undefined)
    useLayoutEffect(() => {
      if (blocked || !resumeFocus.current) return
      if (root.current === document.activeElement) resumeFocus.current.focus({ preventScroll: true })
      resumeFocus.current = null
    }, [blocked])
    const shown = preview ?? index
    const count = levels.length
    const infinite = (active || engaging) && preview === undefined
    const holding = pull === 'hold'
    const label = infinite || holding ? 'Persistent' : levels[shown]?.label ?? (zh ? '默认' : 'Default')
    const hint = holding ? (zh ? '继续按住即可启用' : 'Keep holding to enable')
      : infinite && notice ? (zh ? '使用额度消耗更快' : 'Uses your quota faster') : undefined
    const reset = zh ? '恢复默认推理等级' : 'Reset to default effort'
    const mode = active ? (zh ? '退出持续推理' : 'Turn off Persistent') : (zh ? '开启持续推理' : 'Turn on Persistent')
    const effort = zh ? '推理等级' : 'Reasoning effort'
    const change = async (action: () => Promise<void>) => {
      if (blocked) return
      // Only DSH’s native menu dismisses on blur. Moving focus twice per selection
      // in the theme popup flashes the panel outline and can reposition the view.
      const focused = document.activeElement
      if (native && focused instanceof HTMLElement && root.current?.contains(focused)) {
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
      } finally { setPending(false); setPreview(undefined); setEngaging(false) }
    }
    const setPersistent = (enabled: boolean) => selectPersistent(choice.sessionId, choice.provider, choice.model, enabled)
    const choose = async (id?: string) => {
      if (!selectEffort) return
      themeMenu.current?.beforeSelect()
      const result = await selectEffort({ provider: choice.provider, model: choice.model, ...(id ? { reasoningEffort: id } : {}) })
      if (!result?.ok) throw Error(result?.error?.message ?? 'Selection failed')
    }
    const selectLevel = (id?: string) => change(async () => {
      // Keep Persistent on if the directory rejects a new level. Returning to
      // the saved level only needs the mode change, not a duplicate selection.
      if (levels[index]?.id !== id) await choose(id)
      if (active) await setPersistent(false)
    })
    const commit = (next: number | 'persistent') => {
      if (next === 'persistent') {
        if (allowPersistent && !active && !blocked) {
          setEngaging(true)
          void change(() => setPersistent(true))
        }
        return
      }
      if (blocked || (!active && index === next) || !levels[next]) { setPreview(undefined); return }
      setPreview(next)
      void selectLevel(levels[next].id)
    }
    const disabled = blocked || !selectEffort || !count || (!active && count === 1 && index === 0)
    // Keep the focused thumb mounted and focusable while the theme saves. The
    // gesture bindings are suspended and commit() rejects input until it settles.
    const savingInPopup = !native && pending
    const settle = useRef(commit)
    useLayoutEffect(() => { settle.current = commit })
    useLayoutEffect(() => {
      if (!row.current || disabled) return
      return bindSlider(row.current, { count, index, active: !!active, preview: setPreview,
        pull: allowPersistent ? setPull : undefined, commit: next => settle.current(next) })
    }, [disabled, count, index, active, allowPersistent])
    const open = openModels ?? (native ? () => native.click() : undefined)
    const title = zh ? `切换模型：${name}` : `Change model: ${name}`
    const fixed = !allowPersistent && (!count || (count === 1 && levels[0].id === standard))
    const lock = zh ? '推理等级已锁定' : 'Reasoning effort locked'
    const slider = h('div', { className: 'cw-rail', 'data-paused': fixed || (locked && !busy) || !count || undefined,
      style: { '--cw-stop': infinite ? 'calc(100% + var(--cw-dock))' : position(Math.max(0, shown), count) } },
      shown >= 0 && h('div', { className: 'cw-fill' }),
      levels.map(({ id }, i) => h('span', { key: id, className: 'cw-point', 'data-lit': i < shown || undefined,
        style: { left: position(i, count) } })),
      count > 0 && h('span', { className: 'cw-knob' }),
      allowPersistent && h('span', { className: 'cw-sky', 'aria-hidden': true }, (infinite || pull) && stars.map((style, key) =>
        h('span', { key, className: 'cw-star', style }))),
      h('input', { type: 'range', min: 0, max: infinite ? count : Math.max(count - 1, 0), step: 1,
        disabled: disabled && !savingInPopup, 'aria-disabled': savingInPopup || undefined,
        value: infinite ? count : Math.max(0, shown), 'aria-label': effort, 'aria-valuetext': label,
        onChange: (event: ChangeEvent<HTMLInputElement>) => commit(event.currentTarget.valueAsNumber),
        onPointerDown: (event: PointerEvent<HTMLInputElement>) => { if (savingInPopup) event.preventDefault() },
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
            if (savingInPopup) event.preventDefault()
            event.stopPropagation()
          }
        },
      }))

    return h('div', { className: 'cw-power', ref: root, tabIndex: native ? -1 : undefined, role: 'group', 'aria-label': effort, 'aria-busy': pending,
      'data-infinite': infinite || undefined, 'data-pull': pull,
      'data-surface': openModels ? 'effort' : native ? 'native' : 'inline', 'data-efforts': hasReasoning ? '' : undefined,
    },
    h('style', null, powerStyle),
    h('div', { className: 'cw-title', 'aria-live': 'polite', title: label }, h('span', { key: label }, label)),
    h(open ? 'button' : 'div', { className: 'cw-model', title: name,
      ...(open ? { type: 'button', role: 'menuitem', 'aria-label': title, disabled: locked || pending, onClick: open } : {}),
    }, h('span', { key: hint ?? name, className: hint ? 'cw-hint' : undefined }, hint ?? shortName(name)),
    open && !hint && icon('M9 5l7 7-7 7', 10, 2.5)),
    fixed || (locked && !busy)
      ? h('span', { className: 'cw-lock', role: 'img', title: lock, 'aria-label': lock },
        icon('M6 10h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3', 16))
      : h('button', { className: 'cw-reset', type: 'button', role: 'menuitem', title: reset, 'aria-label': reset,
        disabled: blocked || (!active && levels[index]?.id === standard), onClick: () => selectLevel(standard),
      }, icon('M3.5 4.5v6h6 M4 10a8.5 8.5 0 1 1 1.5 7.4', 16)),
    (count > 0 || allowPersistent) && h('div', { className: 'cw-row', ref: row }, slider,
      allowPersistent && h('button', { className: 'cw-infinity', type: 'button', role: 'switch', 'aria-label': 'Persistent', title: mode,
        'aria-checked': active === true, disabled: blocked, onClick: () => change(() => setPersistent(!active)),
      }, h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: infinity }), holding && h('path', { d: infinity, className: 'cw-charge', pathLength: 1 })))),
    error && h('div', { className: 'cw-error', role: 'alert' }, error))
  }
}
