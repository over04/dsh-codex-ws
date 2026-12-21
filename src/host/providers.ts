import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import { isRecord, record, type Fields } from '../shared/contracts.ts'

export interface Route {
  provider: string
  entry: LlmConfigurableProvider
  profile: Fields
}

function supportedRoute(entry: LlmConfigurableProvider, profile: unknown, registered: boolean, override: boolean) {
  if (!registered || !isRecord(profile)) return false
  // A provider with its own authentication headers must stay with its native adapter.
  if (Object.keys(record(profile.headers)).length || entry.nativeAuth?.oauth === true) return false
  // A catalog default, a provider name, or a model id is not a protocol selection.
  if (profile.api !== 'openai-responses' || entry.provider === 'openai-codex') return false
  const { settingsNs, settingsPath } = entry
  if (!Array.isArray(settingsPath)) return false
  // DSH exposes pi-ai profiles as dictionary entries or (0.3+) standalone provider rows.
  if (settingsPath.length !== 0 && !(settingsNs === 'llm-pi-ai' && settingsPath.length === 2 &&
      settingsPath[0] === 'providers' && settingsPath[1] === entry.provider)) return false
  return override || (typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv.trim().length > 0)
}

/**
 * Resolve eligible routes from detached Host metadata. `profileAt` reads only
 * the redacted settings value; it must not return secrets.
 */
export function eligibleProviderRoutes(
  entries: LlmConfigurableProvider[],
  registeredProviders: { id: string }[],
  profileAt: (entry: LlmConfigurableProvider) => unknown,
  override = false,
): Route[] {
  const registered = new Set(
    (Array.isArray(registeredProviders) ? registeredProviders : [])
      .map((provider) => provider?.id)
      .filter((id) => typeof id === 'string'),
  )
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    if (typeof entry?.provider !== 'string') return []
    let profile
    try { profile = profileAt(entry) } catch { return [] }
    if (!supportedRoute(entry, profile, registered.has(entry.provider), override)) return []
    return [{ provider: entry.provider, entry, profile: record(profile) }]
  })
}
