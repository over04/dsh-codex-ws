/**
 * Routes which this plugin can serve without guessing at provider-native
 * authentication or a different wire protocol. OpenAI keeps its historical
 * interception behavior; additional routes must opt in explicitly through a
 * registered llm-pi-ai OpenAI-compatible profile with an API-key reference.
 * Both Completions and Responses profiles may opt into the Responses transport;
 * the endpoint must support Responses when WS or Fast is enabled.
 */
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import { isRecord, record, type Fields } from '../shared/contracts.ts'

export interface Route {
  provider: string
  entry?: LlmConfigurableProvider
  profile?: Fields
}

function supportedRoute(entry: LlmConfigurableProvider, profile: unknown, registered: boolean) {
  if (!registered || !isRecord(profile)) return false
  // A provider with its own authentication headers must stay with its native adapter.
  if (Object.keys(record(profile.headers)).length || entry.nativeAuth?.oauth === true) return false
  if (entry.provider === 'openai') {
    return !profile.api || profile.api === 'openai-responses' || profile.api === 'openai-completions'
  }
  if (entry?.provider === 'openai-codex' || entry?.settingsNs !== 'llm-pi-ai') return false
  if (!Array.isArray(entry.settingsPath) || entry.settingsPath[0] !== 'providers' || entry.settingsPath.length !== 2 || entry.settingsPath[1] !== entry.provider) return false
  if (profile.api !== 'openai-responses' && profile.api !== 'openai-completions') return false
  return typeof profile.apiKeyEnv === 'string' && profile.apiKeyEnv.trim().length > 0
}

/**
 * Resolve eligible routes from detached Host metadata. `profileAt` reads only
 * the redacted settings value; it must not return secrets.
 */
export function eligibleProviderRoutes(
  entries: LlmConfigurableProvider[],
  registeredProviders: { id: string }[],
  profileAt: (entry: LlmConfigurableProvider) => unknown,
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
    if (!supportedRoute(entry, profile, registered.has(entry.provider))) return []
    return [{ provider: entry.provider, entry, profile: record(profile) }]
  })
}
