import type { PowerProps } from './power.ts'

export type Portal = (children: import('react').ReactNode, target: Element) => import('react').ReactElement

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
    return React.createElement(React.Fragment, null, React.createElement('span', { ref: anchor, hidden: true }),
      target && portal(React.createElement(Panel, { ...props, openModels: open,
        locked: props.locked || !!model.current?.disabled || !!effort.current?.disabled }), target))
  }
}
