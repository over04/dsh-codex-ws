import type { PowerProps } from './power.ts'

export type Portal = (children: import('react').ReactNode, target: Element) => import('react').ReactElement

// Keep this in the composer, not the portaled popup. The theme measures the model
// seat even while the popup is closed. Different effort names must not reflow it.
const composerStyle = `
[data-composer-card]:has(.cw-theme-anchor) .dsh-claude-model-seat .dsh-claude-effort-btn {
  box-sizing:border-box; inline-size:5em; justify-content:center;
}
[data-composer-card]:has(.cw-theme-anchor) .dsh-claude-model-seat .dsh-claude-effort-btn-label {
  min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
}
/* The theme has its own dedicated effort indicator. Keep the status announcement
   accessible without adding another ∞ to the width of the transport badge. */
[data-composer-card]:has(.dsh-claude-model-seat .dsh-claude-effort-btn) .dsh-codex-ws-status .cw-persistent-on {
  position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden;
}
[data-composer-card]:has(.cw-persistent-on) .dsh-claude-model-seat .dsh-claude-effort-btn-label { display:none }
[data-composer-card]:has(.cw-persistent-on) .dsh-claude-model-seat .dsh-claude-effort-btn::after { content:"∞"; font-size:16px }
`

// dsh-claude-style 0.23 also hosts a separate effort popover outside the menu
// option slot. Use its own trigger, positioning, dismissal and model chooser.
// Only attach inside the popover belonging to this composer, never external pickers.
export function createThemeBridge(React: typeof import('react'), portal: Portal, Panel: import('react').ComponentType<PowerProps>) {
  return function ThemeBridge(props: PowerProps) {
    const anchor = React.useRef<HTMLSpanElement>(null)
    const [target, setTarget] = React.useState<HTMLElement>()
    const model = React.useRef<HTMLButtonElement | null>(null)
    const effort = React.useRef<HTMLButtonElement | null>(null)
    const open = React.useCallback(() => model.current?.click(), [])
    React.useLayoutEffect(() => {
      const card = anchor.current?.closest<HTMLElement>('[data-composer-card]')
      if (!card) return
      const locate = (event?: Event) => {
        if (event && !(event.target instanceof Element && event.target.closest('.dsh-claude-effort-btn'))) return
        const seat = card.querySelector('.dsh-claude-model-seat:has(.dsh-claude-effort-btn)')
        const picker = seat?.querySelector<HTMLButtonElement>('.dsh-claude-model-btn')
        const host = document.querySelector<HTMLElement>('.dsh-claude-effort-popover[data-dsh-claude-model-owner="composer"]')
        if (!seat || !picker || !host || !card.getClientRects().length) return
        model.current = picker
        effort.current = seat.querySelector<HTMLButtonElement>('.dsh-claude-effort-btn')
        setTarget(host)
      }
      locate()
      const events = ['pointerover', 'pointerdown', 'focusin', 'click']
      for (const name of events) card.addEventListener(name, locate, true)
      return () => { for (const name of events) card.removeEventListener(name, locate, true) }
    }, [])
    return React.createElement(React.Fragment, null,
      React.createElement('span', { ref: anchor, hidden: true, className: 'cw-theme-anchor' }, React.createElement('style', null, composerStyle)),
      target && portal(React.createElement(Panel, { ...props, openModels: open,
        locked: props.locked || !!model.current?.disabled || !!effort.current?.disabled }), target))
  }
}
