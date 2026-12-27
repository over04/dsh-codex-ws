import type { HostContext } from './context.ts'
import type { SocketPool } from '../features/transport.ts'
import { poolKey } from '../features/continuation.ts'
import { resolveSettings, hasOverride } from './config.ts'
import { eligibleProviderRoutes, type Route } from './providers.ts'
import { MODEL_DEFAULTS, modelSettings, record, type ProviderState } from '../shared/contracts.ts'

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
  const liteDecisions = new Map<string, { provider: string; model: string; standard: boolean }>()
  const remember = (set: Set<string>, key: string) => () => {
    if (set.size >= 256) set.delete(set.values().next().value ?? '')
    set.add(key)
  }
  const resetStandardResponses = (provider: string, model: string) => {
    for (const [key, owner] of liteDecisions) {
      if (owner.provider === provider && owner.model === model) liteDecisions.delete(key)
    }
  }
  const runtime = async (route: Route, prefs: ProviderState, persistent = false, model?: string) => {
    const { transport, cacheTtl } = prefs
    const provider = hasOverride(config) ? {} : await inheritedProvider(route)
    const settings = { ...resolveSettings(config, provider, route.provider), transport, cacheTtl, persistent, socketPool,
      ...(model ? modelSettings(prefs, model) : MODEL_DEFAULTS) }
    if (!model) return { settings, transport }
    // Credential, endpoint, provider and model are all part of the capability key.
    const key = poolKey(settings, undefined, route.provider, undefined, model)
    // A late rejection may only mark the decision for the configuration that sent the request.
    const decision = liteDecisions.get(key) ?? { provider: route.provider, model, standard: false }
    if (settings.responsesLite && !liteDecisions.has(key)) {
      if (liteDecisions.size >= 256) liteDecisions.delete(liteDecisions.keys().next().value ?? '')
      liteDecisions.set(key, decision)
    }
    return {
      transport,
      settings: {
        ...settings,
        standardResponses: decision.standard,
        rememberStandardResponses: () => { decision.standard = true },
        ...(persistent ? { localClock: localClocks.has(key), rememberLocalClock: remember(localClocks, key) } : {}),
      },
    }
  }

  return { eligibleRoutes, runtime, resetStandardResponses }
}
