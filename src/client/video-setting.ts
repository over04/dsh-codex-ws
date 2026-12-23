import { allowsVideo, type ProviderState } from '../shared/contracts.ts'

/** Match the adjacent checkbox in both DSH releases, without importing a private client module. */
export function videoCheckbox(React: typeof import('react'), inputs: HTMLElement, zh: boolean, checked: boolean,
  disabled: boolean, change: () => void) {
  const h = React.createElement
  const label = inputs.querySelector('label')
  const control = label?.firstElementChild
  return h('label', { className: label?.className, 'data-cw-video-setting': '' },
    h('span', { className: control?.className },
      h('input', { type: 'checkbox', checked, disabled, onChange: change }),
      h('span', { className: control?.children[1]?.className, 'aria-hidden': true },
        h('svg', { width: 12, height: 12, viewBox: '0 0 12 12' },
          h('path', { d: 'M2 6l3 3 5-6', stroke: 'currentColor', strokeWidth: 1.6, fill: 'none' }))),
      h('span', { className: control?.children[2]?.className, 'aria-hidden': true })),
    h('span', null, zh ? '视频' : 'Video'))
}

/** Decorate the option only; leave the trigger, existing badges and custom labels intact. */
export function videoBadgeStyle(rows: ProviderState[]) {
  const selectors = rows.flatMap(row => {
    const models = new Set(['gpt-6.3-astra', ...Object.keys(row.videoModels ?? {})])
    return [...models].filter(model => allowsVideo(row, model)).map(model =>
      `[role="menuitemradio"] [data-provider-id="${CSS.escape(row.provider)}"][data-model-id="${CSS.escape(model)}"]::after`)
  })
  if (!selectors.length) return ''
  return `${selectors.join(',')} {
    content:""; display:inline-block; vertical-align:middle; width:14px; height:12px; margin-inline-start:6px;
    background:currentColor; opacity:.72;
    mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 12'%3E%3Crect x='1' y='1' width='9' height='10' rx='2'/%3E%3Cpath d='M11 4L15 1V11L11 8Z'/%3E%3C/svg%3E") center / contain no-repeat;
  }`
}
