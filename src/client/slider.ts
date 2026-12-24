export type Pull = 'approach' | 'hold' | undefined
export const holdMs = 1000

interface SliderOptions {
  count: number
  index: number
  active: boolean
  pull?: (stage: Pull) => void
  preview(index: number | undefined): void
  commit(index: number | 'persistent'): void
}

// Keep the native range discrete for keyboard/assistive input. Pointer travel is
// continuous between the same stops, with only one directory write on release.
export function position(index: number, count: number) {
  if (count <= 1) return '50%'
  return `calc(13px + (100% - 26px) * ${index / (count - 1)})`
}

export function bindSlider(row: HTMLElement, { count, index, active, pull, preview, commit }: SliderOptions) {
  const range = row.querySelector<HTMLInputElement>('input[type="range"]')
  if (!range) return
  const last = count - 1
  const clamp = (n: number) => Math.max(0, Math.min(last, n))
  let drag: { id: number; start: number; y: number; left: number; span: number; dock: boolean; offset: number; touch: boolean } | undefined
  let charge: number | undefined
  let wheel: number | undefined
  let cursor: number | undefined
  let suppressClick = false

  // Move only the artwork between stops. React updates the title and dots on
  // crossing a midpoint, not on every pixel of a high-frequency pointer stream.
  const show = (next: number, overshoot = 0) => {
    const snap = Math.round(next)
    row.style.setProperty('--cw-drag', overshoot > 0 ? `calc(100% - ${13 - overshoot}px)` : position(next, count))
    if (cursor === undefined || Math.round(cursor) !== snap) preview(snap)
    cursor = next
  }
  const disarm = () => {
    if (charge === undefined) return
    window.clearTimeout(charge)
    charge = undefined
    pull?.(undefined)
  }
  const finish = (save: boolean) => {
    const next = cursor
    disarm()
    window.clearTimeout(wheel)
    wheel = undefined
    cursor = undefined
    drag = undefined
    row.style.removeProperty('--cw-drag')
    row.style.removeProperty('--cw-pull')
    delete row.dataset.dragging
    if (next === undefined) return
    if (save) commit(Math.round(next))
    else preview(undefined)
  }
  // Entering the dock is a preview. Only a deliberate, uninterrupted hold
  // commits Persistent; letting go earlier just picks the highest normal level.
  const arm = (touch: boolean) => {
    if (!pull || charge !== undefined) return
    pull('approach')
    charge = window.setTimeout(() => {
      pull('hold')
      charge = window.setTimeout(() => {
        finish(false)
        commit('persistent')
      }, holdMs)
    }, touch ? 400 : 1000)
  }
  const point = ({ clientX: x, clientY: y }: PointerEvent) => {
    if (!drag) return
    const { left, span, start, offset, dock, touch } = drag
    if (Math.abs(x - start) > 2 && !row.hasAttribute('data-dragging')) row.dataset.dragging = ''
    // The round ∞ control is itself the handle across the gap to the rail.
    // Hand off at the same pixel; dragging back into the dock cancels the exit.
    const beyond = x - offset - left - span
    if (!active && pull && x - start > 5 && beyond > (touch ? 9 : 14) && Math.abs(y - drag.y) < 54) {
      show(last, 13 + Math.min(7, Math.max(0, beyond - 13) * .25))
      arm(touch)
      return
    }
    disarm()
    if (dock && beyond > 13) {
      if (start - x > 4) suppressClick = true
      row.style.setProperty('--cw-pull', `${Math.max(0, start - x)}px`)
      if (cursor !== undefined) {
        cursor = undefined
        preview(undefined)
        row.style.removeProperty('--cw-drag')
      }
      return
    }
    if (dock) suppressClick = true
    show(clamp((x - offset - left) / span * last), dock && last > 0 ? beyond : 0)
  }
  const down = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary || drag || !(event.target instanceof HTMLElement)) return
    suppressClick = false
    const orb = event.target.closest('.cw-infinity')
    const dock = !!orb
    if (dock ? !active : event.target !== range) return
    if (wheel !== undefined) finish(false)
    const rect = range.getBoundingClientRect()
    const left = rect.left + 13
    const span = Math.max(1, rect.width - 26)
    const distance = event.clientX - left - index / Math.max(1, last) * span
    const box = orb?.getBoundingClientRect()
    const offset = box ? event.clientX - box.left - box.width / 2
      : !active && index >= 0 && Math.abs(distance) <= 14 ? distance : 0
    drag = { id: event.pointerId, start: event.clientX, y: event.clientY, left, span, offset, dock, touch: event.pointerType === 'touch' }
    event.target.setPointerCapture(event.pointerId)
    if (!dock) {
      event.preventDefault() // Do not also run the browser’s step-by-step drag.
      if (event.pointerType !== 'touch') range.focus({ preventScroll: true })
      point(event)
    }
  }
  const move = (event: PointerEvent) => { if (drag?.id === event.pointerId) point(event) }
  const up = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return
    point(event)
    finish(true)
  }
  const blur = () => finish(false)
  const cancel = (event: PointerEvent) => { if (drag?.id === event.pointerId) finish(false) }
  const click = (event: MouseEvent) => {
    if (suppressClick && event.detail) { event.preventDefault(); event.stopPropagation() }
  }
  const scroll = (event: WheelEvent) => {
    if (event.ctrlKey || drag) return
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : -event.deltaY
    if (!delta || (active && cursor === undefined && delta > 0)) return
    event.preventDefault()
    const step = event.deltaMode ? Math.sign(delta) : Math.max(-1, Math.min(1, delta / 60))
    show(clamp((cursor ?? (active ? count : Math.max(0, index))) + step))
    window.clearTimeout(wheel)
    wheel = window.setTimeout(() => finish(true), 140)
  }
  window.addEventListener('blur', blur)
  row.addEventListener('pointerdown', down)
  row.addEventListener('pointermove', move)
  row.addEventListener('pointerup', up)
  row.addEventListener('pointercancel', cancel)
  row.addEventListener('lostpointercapture', cancel)
  row.addEventListener('click', click, true)
  row.addEventListener('wheel', scroll, { passive: false })
  return () => {
    finish(false)
    window.removeEventListener('blur', blur)
    row.removeEventListener('pointerdown', down)
    row.removeEventListener('pointermove', move)
    row.removeEventListener('pointerup', up)
    row.removeEventListener('pointercancel', cancel)
    row.removeEventListener('lostpointercapture', cancel)
    row.removeEventListener('click', click, true)
    row.removeEventListener('wheel', scroll)
  }
}
