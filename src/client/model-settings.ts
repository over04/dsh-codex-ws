import { FAST_MODES, type Effort, type ModelSettings } from '../shared/contracts.ts'

export const modelSettingsStyles = `
.dsh-codex-settings {
  display:grid; grid-column:1 / -1; gap:8px; min-width:0; container-type:inline-size;
  padding-top:12px; border-top:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-interactive-bg-hover));
  color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px;
}
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-settings { display:none }
.dsh-codex-settings .cw-model-head, .dsh-codex-settings .cw-model-label { display:flex; align-items:center; overflow-wrap:anywhere }
.dsh-codex-settings .cw-model-head { justify-content:space-between; gap:8px; color:var(--dsw-alias-label-primary); font-size:13px; font-weight:500 }
.dsh-codex-settings .cw-model-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); align-items:start; gap:8px 20px }
.dsh-codex-settings .cw-model-field { display:grid; grid-template-columns:minmax(0, 1fr) 112px; align-items:center; gap:4px 6px }
.dsh-codex-settings button {
  display:inline-grid; place-items:center; flex:none; min-height:28px; padding:0 6px; font:inherit; cursor:pointer;
  border:0; border-radius:var(--dsw-radius-sm, 6px); color:inherit; background:none;
}
.dsh-codex-settings .cw-model-head button { color:var(--dsw-alias-label-tertiary); font-size:12px; font-weight:400 }
.dsh-codex-settings button:is(:hover,[aria-expanded=true]):not(:disabled) {
  background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary);
}
.dsh-codex-settings select {
  box-sizing:border-box; width:100%; min-width:0; padding:4px 6px; min-height:30px;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1, transparent); font:inherit; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:var(--dsw-radius-sm, 6px);
}
.dsh-codex-settings :disabled { cursor:default; opacity:.5 }
.dsh-codex-settings :is(button,select):focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
.dsh-codex-settings [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-settings [role=note] {
  grid-column:1 / -1; padding:8px 10px; overflow-wrap:anywhere; border-radius:var(--dsw-radius-md, 10px);
  background:var(--dsw-alias-interactive-bg-hover);
}
@container (max-width: 550px) {
  .dsh-codex-settings .cw-model-fields { grid-template-columns:minmax(0, 1fr) }
}
@container (max-width: 250px) {
  .dsh-codex-settings .cw-model-field { grid-template-columns:minmax(0, 1fr) }
}
@media (pointer:coarse) {
  .dsh-codex-settings button { min-height:36px; padding:0 10px }
  .dsh-codex-settings select { min-height:36px; font-size:16px }
}`

interface ModelSettingsProps {
  zh: boolean
  value: ModelSettings
  efforts: readonly Effort[]
  changed: boolean
  disabled: boolean
  error?: string
  change(settings: Partial<ModelSettings>): void
  reset(): void
}

export function createModelSettings(React: typeof import('react')) {
  const h = React.createElement
  return function ModelSettingsControl({ zh, value, efforts, changed, disabled, error, change, reset }: ModelSettingsProps) {
    const [expanded, setExpanded] = React.useState(false)
    const id = React.useId()
    const helpId = id + '-lite-help'
    const help = zh ? 'Responses Lite说明' : 'Responses Lite guide'
    // Model names are copy only and never influence the selected values.
    const guide = zh
      ? '第三方模型和 GPT-5.5 选禁用。GPT-5.6、GPT-6 系列（含 GPT-6.3 Astra）和 Daybreak 选启用。'
      : 'Off for third-party models and GPT-5.5. On for GPT-5.6, the GPT-6 family (including GPT-6.3 Astra) and Daybreak.'
    const title = zh ? 'Codex 设置' : 'Codex settings'
    const unspecified = zh ? '不指定' : 'Unspecified'
    const field = <T extends string>(key: keyof ModelSettings, label: string, current: T, options: readonly T[],
      names: Record<T, string>, update: (next: T) => void, unavailable = false) => {
      const inputId = id + '-' + key
      const lite = key === 'responsesLite'
      return h('div', { className: 'cw-model-field' },
        h('span', { className: 'cw-model-label' },
          h('label', { htmlFor: inputId }, label),
          lite && h('button', { type: 'button', 'aria-label': help, 'aria-expanded': expanded, 'aria-controls': helpId,
            onClick: () => setExpanded(!expanded),
          }, h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true },
            h('circle', { cx: 10, cy: 10, r: 8, stroke: 'currentColor', strokeWidth: 1.5 }),
            h('path', { d: 'M10 5.8v5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
            h('circle', { cx: 10, cy: 14, r: 1, fill: 'currentColor' })))),
        h('select', { id: inputId, 'aria-label': label, 'aria-describedby': lite && expanded ? helpId : undefined,
          value: current, disabled: disabled || unavailable,
          onChange: (event: import('react').ChangeEvent<HTMLSelectElement>) => {
            const next = options.find(option => option === event.currentTarget.value)
            if (!disabled && !unavailable && next !== undefined && next !== current) update(next)
          },
        }, options.map(option => h('option', { key: option, value: option }, names[option]))),
        lite && h('div', { id: helpId, hidden: !expanded, role: 'note', 'aria-label': help }, expanded && guide))
    }
    return h('div', { className: 'dsh-codex-settings', role: 'group', 'aria-label': title,
      onKeyDown: (event: import('react').KeyboardEvent) => {
        if (expanded && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setExpanded(false) }
      },
    },
      h('div', { className: 'cw-model-head' }, title,
        h('button', { type: 'button', disabled: disabled || !changed, onClick: reset }, zh ? '恢复模型默认' : 'Reset model defaults')),
      h('div', { className: 'cw-model-fields' },
        field('responsesLite', 'Responses Lite', value.responsesLite ? 'on' : 'off', ['off', 'on'] as const,
          { off: zh ? '禁用' : 'Off', on: zh ? '启用' : 'On' }, next => change({ responsesLite: next === 'on' })),
        field('fast', zh ? '加速模式' : 'Speed', value.fast, FAST_MODES,
          { disabled: zh ? '禁用' : 'Off', fast: 'Fast', ultrafast: 'Ultrafast' }, fast => change({ fast })),
        field('effort', zh ? '默认推理强度' : 'Default reasoning effort', value.effort, ['default', ...efforts] as const,
          { default: unspecified, none: zh ? '无' : 'None', minimal: zh ? '极低' : 'Minimal', low: zh ? '低' : 'Low',
            medium: zh ? '中' : 'Medium', high: zh ? '高' : 'High', xhigh: zh ? '极高' : 'Extra high', max: 'Max', ultra: 'Ultra' },
          effort => change({ effort }), !efforts.length),
        field('summary', zh ? '推理摘要' : 'Reasoning summary', value.summary, ['auto', 'none', 'concise', 'detailed'] as const,
          { auto: zh ? '自动' : 'Auto', none: zh ? '关闭' : 'Off', concise: zh ? '简短' : 'Concise', detailed: zh ? '详细' : 'Detailed' },
          summary => change({ summary }), !efforts.length),
        field('verbosity', zh ? '输出详略' : 'Output verbosity', value.verbosity, ['default', 'low', 'medium', 'high'] as const,
          { default: unspecified, low: zh ? '简短' : 'Concise', medium: zh ? '适中' : 'Medium', high: zh ? '详细' : 'Detailed' },
          verbosity => change({ verbosity }))),
      error && h('div', { role: 'alert' }, error))
  }
}
