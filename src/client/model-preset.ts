import { isModelPreset, MODEL_PRESETS, type ModelPreset } from '../shared/contracts.ts'

export const presetStyles = `
.dsh-codex-preset {
  grid-column:1 / -1; min-width:0; max-width:100%; box-sizing:border-box;
  color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px;
}
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-preset { display:none }
.dsh-codex-preset .cw-preset-row { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px }
.dsh-codex-preset .cw-preset-heading { display:inline-flex; align-items:center; min-width:0 }
.dsh-codex-preset button {
  display:inline-grid; place-items:center; padding:0; width:28px; height:28px;
  border:0; border-radius:var(--dsw-radius-sm, 6px); color:inherit; background:none; cursor:pointer;
}
.dsh-codex-preset button:is(:hover,[aria-expanded=true]) {
  background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary);
}
.dsh-codex-preset select {
  box-sizing:border-box; min-width:0; max-width:100%; margin-inline-start:auto; padding:4px 6px; min-height:30px;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1, transparent); font:inherit; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:var(--dsw-radius-sm, 6px);
}
.dsh-codex-preset select:disabled { cursor:default; opacity:.5 }
.dsh-codex-preset :is(button,select):focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
.dsh-codex-preset [data-cw-preset-help] {
  margin-top:6px; padding:8px 10px; overflow-wrap:anywhere; border-radius:var(--dsw-radius-md, 10px);
  background:var(--dsw-alias-interactive-bg-hover);
}
.dsh-codex-preset dl { margin:0 0 6px; display:grid; gap:3px 10px; grid-template-columns:minmax(0, max-content) minmax(45%, 1fr) }
.dsh-codex-preset dt { font-weight:500; color:var(--dsw-alias-label-primary) }
.dsh-codex-preset dd { margin:0 }
@media (pointer:coarse) {
  .dsh-codex-preset button { width:36px; height:36px }
  .dsh-codex-preset select { min-height:36px; font-size:16px }
}`

interface PresetProps {
  zh: boolean
  value: ModelPreset
  disabled: boolean
  change(preset: ModelPreset): void
}

export function createPresetControl(React: typeof import('react')) {
  const h = React.createElement
  return function ModelPresetControl({ zh, value, disabled, change }: PresetProps) {
    const [expanded, setExpanded] = React.useState(false)
    const id = React.useId()
    const helpId = id + '-help'
    const label = zh ? 'Codex 预设' : 'Codex preset'
    const help = zh ? '预设说明' : 'Preset guide'
    const choices: Record<ModelPreset, [string, string]> = zh ? {
      'third-party': ['第三方（默认）', '第三方或未知模型。标准协议，推理强度由模型决定。'],
      standard: ['标准 · 中', 'GPT-5.5'],
      'lite-low': ['Lite · 低', 'GPT-6.3 Astra、GPT-6.2 Sol'],
      'lite-medium': ['Lite · 中', 'GPT-6 Sol、GPT-6 Luna'],
      'lite-low-basic': ['Lite · 低 · 无加速', 'Daybreak Blue'],
      'lite-detailed': ['Lite · 中 · 详细', 'Daybreak Red，详细输出，不加速。'],
    } : {
      'third-party': ['Third-party (default)', 'Third-party or unknown models. Standard protocol, model-defined effort.'],
      standard: ['Standard · Medium', 'GPT-5.5'],
      'lite-low': ['Lite · Low', 'GPT-6.3 Astra, GPT-6.2 Sol'],
      'lite-medium': ['Lite · Medium', 'GPT-6 Sol, GPT-6 Luna'],
      'lite-low-basic': ['Lite · Low · No speedup', 'Daybreak Blue'],
      'lite-detailed': ['Lite · Medium · Detailed', 'Daybreak Red, detailed output, no speedup.'],
    }
    return h('div', { className: 'dsh-codex-preset' },
      h('div', { className: 'cw-preset-row' },
        h('span', { className: 'cw-preset-heading' },
          h('label', { htmlFor: id }, label),
          h('button', { type: 'button', 'aria-label': help, 'aria-expanded': expanded, 'aria-controls': helpId,
            onClick: () => setExpanded(!expanded),
            onKeyDown: (event: import('react').KeyboardEvent) => {
              if (expanded && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setExpanded(false) }
            },
          }, h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': true },
            h('circle', { cx: 10, cy: 10, r: 8, stroke: 'currentColor', strokeWidth: 1.5 }),
            h('path', { d: 'M10 5.8v5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' }),
            h('circle', { cx: 10, cy: 14, r: 1, fill: 'currentColor' })))),
        h('select', { id, 'aria-label': label, value, disabled,
          onChange: (event: import('react').ChangeEvent<HTMLSelectElement>) => {
            const next = event.currentTarget.value
            if (!disabled && isModelPreset(next) && next !== value) change(next)
          },
        }, MODEL_PRESETS.map(key => h('option', { key, value: key }, choices[key][0])))),
      h('div', { id: helpId, 'data-cw-preset-help': '', hidden: !expanded, role: 'note', 'aria-label': help },
        expanded && h('dl', null, MODEL_PRESETS.flatMap(key => [
          h('dt', { key }, choices[key][0]), h('dd', { key: key + '-example' }, choices[key][1]),
        ])),
        expanded && (zh ? '低、中指默认推理强度。仅第三方预设默认使用自动摘要。渠道手动设置的 Responses Lite 优先。'
          : 'Low and Medium set the default reasoning effort. Only Third-party uses automatic summaries. Manual Responses Lite settings on the provider take precedence.')))
  }
}
