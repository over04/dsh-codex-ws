import { EFFORTS, isRecord, record, validId, type Effort, type Fields } from '../shared/contracts.ts'

// Only explicitly declared wire mappings constrain the user's choice of a default level.
function declaredEfforts(mapping: unknown): Effort[] | undefined {
  if (mapping === false) return []
  if (!isRecord(mapping)) return
  return EFFORTS.filter(level => validId(mapping[level]))
}

/** Expose selectable levels only, not the channel profile or its wire mappings. */
export function effortChoices(profile: Fields) {
  const entries = Array.isArray(profile.models)
    ? profile.models.map(item => [record(item).id, item] as const)
    : Object.entries(record(profile.modelOverrides))
  const choices = entries.flatMap(([id, item]) => {
    const levels = declaredEfforts(record(item).reasoningEfforts)
    return validId(id) && levels ? [[id, levels] as const] : []
  })
  return choices.length ? Object.fromEntries(choices) : undefined
}

export function modelInfo(model: string, profile: Fields) {
  const declared = Array.isArray(profile.models) ? profile.models.find(row => record(row).id === model) : undefined
  const overrides = record(profile.modelOverrides)
  const row = record(declared ?? (Object.hasOwn(overrides, model) ? overrides[model] : undefined))
  const compat = { ...record(profile.compat), ...record(row.compat) }
  return { compat, effortMapping: row.reasoningEfforts, efforts: declaredEfforts(row.reasoningEfforts) }
}
