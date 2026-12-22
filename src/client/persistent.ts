import { selectPersistent, type MenuProps } from './adapter.ts'
import { validId } from '../shared/contracts.ts'

export interface ModelSeat { target: HTMLElement; model: string; disabled: boolean; key: string }

// Both supported editors keep the ID first and the numeric capacity fields inside
// the expanded model body. Never infer the ID from a name, row position or localized label.
export function modelSeats(provider: HTMLElement): ModelSeat[] {
  const seats: ModelSeat[] = []
  for (const row of provider.querySelectorAll<HTMLElement>('[data-row-key] > div[data-expanded="true"]')) {
    const id = row.querySelector<HTMLInputElement>(':scope > label > input[type="text"][aria-label]')
    const target = row.querySelector('input[inputmode="numeric"]')?.closest('label')?.parentElement
    if (!id || !target || target.parentElement !== row) continue
    const model = id.value
    seats.push({ target, model, disabled: id.disabled || !validId(model),
      key: JSON.stringify([row.parentElement?.dataset.rowKey, model]) })
  }
  return seats
}

export const persistentStyles = `
.dsh-codex-model {
  grid-column:1 / -1; min-width:0; display:grid; gap:6px; padding-top:12px;
  border-top:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-interactive-bg-hover));
  color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px;
}
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-model { display:none }
.dsh-codex-model .heading { display:flex; align-items:center; gap:6px; min-height:28px }
.dsh-codex-model .help {
  color:inherit; background:none; border:1px solid var(--dsw-alias-label-tertiary); border-radius:50%;
  width:16px; height:16px; line-height:14px; font-size:11px; padding:0; cursor:help;
}
.dsh-codex-model .hint { display:none; overflow-wrap:anywhere }
.dsh-codex-model:has(.help:is(:hover,:focus)) .hint, .dsh-codex-model .hint.open { display:block }
.dsh-codex-model .toggle { margin-inline-start:auto; padding:3px 0 3px 12px; background:none; border:0; cursor:pointer }
.dsh-codex-model [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-menu {
  display:flex; align-items:center; gap:8px; justify-content:space-between; padding:8px 12px;
  width:100%; min-height:36px; border:0; border-radius:8px; background:transparent; cursor:pointer;
  font:inherit; font-size:13px; color:var(--dsw-alias-label-primary); white-space:nowrap;
}
.dsh-codex-menu:hover, .dsh-codex-menu:focus-visible { background:var(--dsw-alias-interactive-bg-hover) }
.dsh-codex-model button:focus-visible, .dsh-codex-menu:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px }
.dsh-codex-menu:disabled, .dsh-codex-model button:disabled { cursor:default; opacity:.5 }
.dsh-codex-toggle {
  display:flex; flex:none; align-items:center; width:36px; height:20px; padding:2px; box-sizing:border-box;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:99px; corner-shape:round;
}
.dsh-codex-toggle::before { content:""; background:var(--dsw-alias-label-primary-foreground); width:16px; height:16px; border-radius:50%; corner-shape:round }
[aria-checked=false] > .dsh-codex-toggle::before { background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground)) }
[aria-checked=true] > .dsh-codex-toggle { justify-content:flex-end; background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill)) }
.dsh-codex-effort-hidden { display:none !important }
`

// The native picker owns the ordinary effort. Suspend its row without selecting,
// clearing or writing a replacement effort into DSH (including the user default).
function suspendEffort(control: HTMLButtonElement) {
  const menu = control.closest('[role="menu"]')
  const model = menu?.querySelector('button[role="menuitem"] [data-provider-id][data-model-id]')
  const effort = model?.closest('button')?.nextElementSibling
  if (!(effort instanceof HTMLButtonElement) || effort.role !== 'menuitem' || effort.disabled ||
      !effort.matches(':has(> span + span + svg)')) return
  effort.classList.add('dsh-codex-effort-hidden')
  effort.disabled = true
  return () => {
    effort.classList.remove('dsh-codex-effort-hidden')
    effort.disabled = false
  }
}

type Choice = { sessionId: string; provider: string; model: string }
export const modeQuery = (choice: Choice) => new URLSearchParams({ ...choice, persistent: '1' }).toString()

export function createPersistentControls(React: typeof import('react'), chinese: () => boolean) {
  const { createElement: h, useState, useLayoutEffect, useSyncExternalStore } = React
  // One stream per visible composer, shared with its portaled options. Until the host
  // confirms the selection, the switch cannot overwrite another browser’s choice.
  const modes = new Map<string, boolean>()
  const listeners = new Set<() => void>()
  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  function update(query: string, active?: boolean) {
    if (modes.get(query) === active) return
    if (active === undefined) modes.delete(query)
    else modes.set(query, active)
    for (const listener of listeners) listener()
  }
  function useMode(query: string) {
    return useSyncExternalStore(subscribe, () => modes.get(query))
  }

  function ModelSwitch({ checked, disabled, change, error }: {
    checked: boolean; disabled: boolean; change: () => void; error?: string
  }) {
    const zh = chinese()
    const [help, setHelp] = useState(false)
    const id = React.useId()
    const name = zh ? 'Persistent 模式' : 'Persistent mode'
    const hint = zh ? '允许在会话中选择 Persistent 持续推理模式，需要上游模型支持。'
      : 'Allow Persistent reasoning in the conversation menu. Requires upstream model support.'
    return h('div', { className: 'dsh-codex-model' },
      h('div', { className: 'heading' }, name,
        h('button', { type: 'button', className: 'help', 'aria-label': zh ? 'Persistent 模式说明' : 'About Persistent mode',
          'aria-describedby': id, onClick: () => setHelp(value => !value), onBlur: () => setHelp(false) }, '?'),
        h('button', { type: 'button', role: 'switch', className: 'toggle', 'aria-label': name, 'aria-checked': checked,
          'aria-describedby': id, disabled, onClick: change }, h('span', { className: 'dsh-codex-toggle', 'aria-hidden': true }))),
      h('div', { id, className: help ? 'hint open' : 'hint' }, hint),
      error && h('div', { role: 'alert' }, error))
  }

  function Option({ choice, locked, reportFailure }: Pick<MenuProps, 'locked' | 'reportFailure'> & { choice: Choice }) {
    const query = modeQuery(choice)
    const active = useMode(query)
    const [pending, setPending] = useState(false)
    const button = React.useRef<HTMLButtonElement>(null)
    useLayoutEffect(() => {
      if (active && button.current) return suspendEffort(button.current)
    }, [active, query])
    const toggle = async () => {
      if (locked || pending || active === undefined) return
      setPending(true)
      try {
        await selectPersistent(choice.sessionId, choice.provider, choice.model, !active)
      } catch {
        reportFailure(chinese() ? '切换 Persistent 失败，请检查模型设置。' : 'Could not switch Persistent. Check model settings.')
      } finally { setPending(false) }
    }
    return h(React.Fragment, null,
      h('style', null, persistentStyles),
      h('button', { ref: button, type: 'button', role: 'switch', className: 'dsh-codex-menu',
        'aria-label': 'Persistent', 'aria-checked': active === true, 'aria-busy': pending || active === undefined,
        disabled: locked || pending || active === undefined, onClick: toggle,
        title: chinese() ? '仅对当前会话和模型生效' : 'For this session and model only',
      }, '∞ Persistent', h('span', { className: 'dsh-codex-toggle', 'aria-hidden': true })))
  }
  function Caption() {
    const ref = React.useRef<HTMLSpanElement>(null)
    useLayoutEffect(() => {
      const card = ref.current?.closest('[data-composer-card]')
      const label = card?.querySelector<HTMLElement>('button[aria-haspopup="menu"] [data-provider-id][data-model-id]')
      const trigger = label?.closest('button')
      if (!trigger || !label) return
      const next = label.parentElement?.nextElementSibling
      const effort = next instanceof HTMLSpanElement && !next.childElementCount ? next : undefined
      const previous = effort?.style.display
      if (effort) effort.style.display = 'none'
      const title = trigger.title, aria = trigger.getAttribute('aria-label')
      const caption = (label.textContent ?? '').trim() + ' · Persistent'
      trigger.title = caption
      trigger.setAttribute('aria-label', caption)
      return () => {
        if (effort) effort.style.display = previous ?? ''
        if (trigger.title === caption) trigger.title = title
        if (trigger.getAttribute('aria-label') === caption) {
          if (aria === null) trigger.removeAttribute('aria-label')
          else trigger.setAttribute('aria-label', aria)
        }
      }
    })
    return h('span', { ref, title: 'Persistent', 'aria-label': 'Persistent', style: { marginInlineStart: 4, fontSize: 15 } }, '∞')
  }
  return { ModelSwitch, Option, Caption, useMode, update }
}
