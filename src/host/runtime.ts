import type { HostContext } from './context.ts'
import type { SocketPool } from '../features/transport.ts'
import { poolKey } from '../features/continuation.ts'
import { resolveSettings, hasOverride } from './config.ts'
import { eligibleProviderRoutes, type Route } from './providers.ts'
import { record, type Preferences } from '../shared/contracts.ts'

export function createRuntime(ctx: HostContext, config: unknown, socketPool?: SocketPool) {
  const eligibleRoutes = (): Route[] => {
    try {
      const namespaces = ctx.settings?.describe({ redactSecrets: true }) ?? []
      const entries = ctx.llm.listConfigurableProviders?.() ?? []
      return eligibleProviderRoutes(entries, ctx.llm.listProviders(), entry => {
        let value = namespaces.find(candidate => candidate.ns === entry.settingsNs)?.value
        for (const key of entry.settingsPath) value = record(value)[key]
        return value
      }, hasOverride(config))
    } catch {
      // Without a confirmed protocol, DSH keeps ownership of the request.
      return []
    }
  }

  const inheritedProvider = async ({ entry, profile }: Route) => {
    try {
      const baseURL = typeof profile.baseURL === 'string' ? profile.baseURL.trim() : ''
      const reference = typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : ''
      let apiKey = ''
      if (reference) {
        // Match llm-pi-ai: a miss in the selected credential service is final.
        const credentials = ctx.get?.('credentials')
        if (credentials !== undefined) {
          const hit = await credentials.resolve(reference)
          if (typeof hit?.value === 'string') apiKey = hit.value.trim()
        } else {
          const environment = ctx.get?.('launchEnvironment')
          const value = environment === undefined ? process.env[reference] : environment.get(reference)?.value
          if (typeof value === 'string') apiKey = value.trim()
        }
      }
      return {
        baseURL: baseURL || (typeof entry.defaultBaseURL === 'string' ? entry.defaultBaseURL.trim() : ''),
        apiKey,
      }
    } catch {
      return {}
    }
  }

  // Only the selected route resolves a credential, and only when making a request.
  const localClocks = new Set<string>()
  const runtime = async (route: Route, { transport, fast, cacheTtl }: Preferences, persistent = false, model?: string) => {
    const provider = hasOverride(config) ? {} : await inheritedProvider(route)
    const settings = { ...resolveSettings(config, provider, route.provider), transport, fast, cacheTtl, persistent, socketPool }
    if (!persistent || !model) return { settings, transport }
    // Credential, endpoint, provider and model are all part of the capability key.
    const key = poolKey(settings, undefined, route.provider, undefined, model)
    const rememberLocalClock = () => {
      if (localClocks.size >= 256) localClocks.delete(localClocks.values().next().value ?? '')
      localClocks.add(key)
    }
    return { transport, settings: { ...settings, localClock: localClocks.has(key), rememberLocalClock } }
  }

  return { eligibleRoutes, runtime }
}
