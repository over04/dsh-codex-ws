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

const mainMenu = '.dsh-claude-model-popover[data-dsh-claude-model-owner="composer"]:not(.dsh-claude-model-popover-sub)'
const rateSlot = '[data-dsh-claude-rate-badge]'

// Claude rebuilds the rows on both selecting and ready. It measures the menu
// synchronously, before the separate React roots for rate tooltips have rendered.
// Reserve only those empty cells. The real badges take over as soon as they mount.
function ratePlaceholders(list: HTMLElement) {
  const rules: string[] = []
  for (const slot of list.querySelectorAll<HTMLElement>(rateSlot)) {
    // The wrapper is display:contents; its first child owns the flex item’s size.
    const cell = slot.firstElementChild
    if (!cell || !cell.getClientRects().length) continue
    const { width, height } = getComputedStyle(cell)
    if (!parseFloat(width) || !parseFloat(height)) continue
    // Match the same row in the rebuilt list, without interpolating model names.
    let path = ''
    for (let row = slot.parentElement; row && row !== list; row = row.parentElement) {
      if (!row.parentElement) break
      const index = Array.prototype.indexOf.call(row.parentElement.children, row) + 1
      path = ` > :nth-child(${index})` + path
    }
    rules.push(`${mainMenu}[data-open="true"] > .dsh-claude-popover-body${path} > ${rateSlot}:empty {
      display:inline-flex !important; flex:none; width:${width}; height:${height}; pointer-events:none;
    }`)
  }
  return rules.join('\n')
}

export function bindThemeMenu(panel: HTMLElement) {
  const menu = panel.closest<HTMLElement>(mainMenu)
  const list = menu?.querySelector<HTMLElement>(':scope > .dsh-claude-popover-body')
  const footer = panel.closest<HTMLElement>('.dsh-claude-model-footer')
  if (!menu || !list || !footer) return
  const style = document.createElement('style')
  panel.appendChild(style)
  let focus: HTMLElement | null = null
  let scrollTop = 0
  const rememberScroll = () => { scrollTop = list.scrollTop }
  const observer = new MutationObserver(records => {
    if (menu.dataset.open !== 'true') {
      style.textContent = ''
      focus = null
      return
    }
    // The theme removes and reinserts the same plugin row. Restore only focus
    // lost to that detach, never focus moved to another control by the user.
    if (!records.some(record => [...record.removedNodes].some(node => node.contains(panel)))) return
    if (list.scrollTop !== scrollTop) list.scrollTop = scrollTop
    if (focus?.isConnected && document.activeElement === document.body) focus.focus({ preventScroll: true })
  })
  observer.observe(menu, { attributeFilter: ['data-open'] })
  observer.observe(footer, { childList: true })
  list.addEventListener('scroll', rememberScroll)
  return {
    beforeSelect() {
      const active = document.activeElement
      focus = active instanceof HTMLElement && panel.contains(active) ? active : null
      rememberScroll()
      const css = ratePlaceholders(list)
      if (css && style.textContent !== css) style.textContent = css
    },
    dispose() {
      observer.disconnect()
      list.removeEventListener('scroll', rememberScroll)
      style.remove()
    },
  }
}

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
