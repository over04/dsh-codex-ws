import { createPowerPanel, type Choice, type PowerProps } from './power.ts'
import { createThemeBridge, type Portal } from './theme-bridge.ts'
import { validId } from '../shared/contracts.ts'

export interface ModelSeat { target: HTMLElement; inputs: HTMLElement | null; model: string; disabled: boolean; key: string }

// Both supported editors keep the ID first and the numeric capacity fields inside
// the expanded model body. Never infer the ID from a name, row position or localized label.
export function modelSeats(provider: HTMLElement): ModelSeat[] {
  const seats: ModelSeat[] = []
  for (const row of provider.querySelectorAll<HTMLElement>('[data-row-key] > div[data-expanded="true"]')) {
    const id = row.querySelector<HTMLInputElement>(':scope > label > input[type="text"][aria-label]')
    const target = row.querySelector('input[inputmode="numeric"]')?.closest('label')?.parentElement
    if (!id || !target || target.parentElement !== row) continue
    const model = id.value
    const inputs = target.querySelector<HTMLElement>(':scope > fieldset > legend + div:has(input[type="checkbox"])')
    seats.push({ target, inputs, model, disabled: id.disabled || !validId(model),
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
li:has(option[value="openai-responses"]:not(:checked)) :is(.dsh-codex-model,[data-cw-video-setting]) { display:none }
.dsh-codex-model .heading { display:flex; align-items:center; gap:6px; min-height:28px }
.dsh-codex-model .help {
  color:inherit; background:none; border:1px solid var(--dsw-alias-label-tertiary); border-radius:50%;
  width:16px; height:16px; line-height:14px; font-size:11px; padding:0; cursor:help;
}
.dsh-codex-model .hint { display:none; overflow-wrap:anywhere }
.dsh-codex-model:has(.help:is(:hover,:focus)) .hint, .dsh-codex-model .hint.open { display:block }
.dsh-codex-model .toggle { margin-inline-start:auto; padding:3px 0 3px 12px; background:none; border:0; cursor:pointer }
.dsh-codex-model [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-model button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px }
.dsh-codex-model button:disabled { cursor:default; opacity:.5 }
.dsh-codex-toggle {
  display:flex; flex:none; align-items:center; width:36px; height:20px; padding:2px; box-sizing:border-box;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:99px; corner-shape:round;
}
.dsh-codex-toggle::before { content:""; background:var(--dsw-alias-label-primary-foreground); width:16px; height:16px; border-radius:50%; corner-shape:round }
[aria-checked=false] > .dsh-codex-toggle::before { background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground)) }
[aria-checked=true] > .dsh-codex-toggle { justify-content:flex-end; background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill)) }
`

// Subscription flags (video, persistent) are not part of a session’s model identity.
export const modeKey = ({ sessionId, provider, model }: Choice) => new URLSearchParams({ sessionId, provider, model }).toString()

export function createPersistentControls(React: typeof import('react'), chinese: () => boolean, portal: Portal) {
  const { createElement: h, useState, useSyncExternalStore } = React
  const Power = createPowerPanel(React, chinese)
  const ThemeBridge = createThemeBridge(React, portal, Option)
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

  function Option(props: Omit<PowerProps, 'active'>) {
    const active = useMode(modeKey(props.choice))
    return h(Power, { ...props, active: props.allowPersistent ? active : false })
  }

  function Caption() {
    return h('span', { className: 'cw-persistent-on', title: 'Persistent', 'aria-label': 'Persistent', style: { marginInlineStart: 4, fontSize: 15 } }, '∞')
  }
  return { ModelSwitch, Option, ThemeBridge, Caption, useMode, update }
}
