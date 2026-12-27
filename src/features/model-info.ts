import { record, type Fields, type ModelPreset } from '../shared/contracts.ts'

// The model name is only a key into user settings. In particular, an alias
// identical to a public model must still get the third-party defaults.
const presets: Record<ModelPreset, { effort?: 'low' | 'medium'; lite: boolean; verbosity?: 'low' | 'high'; priority: boolean }> = {
  'third-party': { lite: false, priority: false },
  standard: { effort: 'medium', lite: false, verbosity: 'low', priority: true },
  'lite-low': { effort: 'low', lite: true, verbosity: 'low', priority: true },
  'lite-medium': { effort: 'medium', lite: true, verbosity: 'low', priority: true },
  'lite-low-basic': { effort: 'low', lite: true, verbosity: 'low', priority: false },
  'lite-detailed': { effort: 'medium', lite: true, verbosity: 'high', priority: false },
}

export function modelInfo(model: string, profile: Fields, preset: ModelPreset = 'third-party') {
  const declared = Array.isArray(profile.models) ? profile.models.find(row => record(row).id === model) : undefined
  const row = record(declared ?? record(profile.modelOverrides)[model])
  const compat = { ...record(profile.compat), ...record(row.compat) }
  const summary = row.reasoningSummary ?? profile.reasoningSummary ?? (preset === 'third-party' ? 'auto' : 'none')
  return {
    ...presets[preset], compat, effortMapping: row.reasoningEfforts,
    summary: compat.supportsReasoningSummary !== false && (summary === 'auto' || summary === 'concise' || summary === 'detailed')
      ? summary : undefined,
  }
}
