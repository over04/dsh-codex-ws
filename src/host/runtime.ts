import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import type { HostContext } from './context.ts'
import { configuredTransport, resolveSettings, hasOverride, TARGET_PROVIDER } from './config.ts'
import { eligibleProviderRoutes, type Route } from './providers.ts'
import { record, type PublicState, type Transport } from '../shared/contracts.ts'

export function createRuntime(ctx: HostContext, config: unknown, state: Readonly<{ transport?: Transport; fast: boolean }>) {
  const routeProfile = (entry: LlmConfigurableProvider | undefined, namespaces = ctx.settings?.describe({ redactSecrets: true })) => {
    let value = namespaces?.find((candidate) => candidate.ns === entry?.settingsNs)?.value
    for (const key of entry?.settingsPath ?? []) value = record(value)[key]
    return record(value)
  }

  /** Registered routes with a protocol and credential this transport can own. */
  const eligibleRoutes = (): Route[] => {
    try {
      const registered = ctx.llm.listProviders()
      const namespaces = ctx.settings?.describe({ redactSecrets: true }) ?? []
      const entries = ctx.llm.listConfigurableProviders?.() ?? []
      const routes = eligibleProviderRoutes(entries, registered, entry => routeProfile(entry, namespaces))
      // Preserve the legacy intercept for the built-in OpenAI route even in
      // compositions which do not expose a settings/configurable directory.
      if (!entries.some(entry => entry.provider === TARGET_PROVIDER) &&
          (registered.some((provider) => provider.id === TARGET_PROVIDER) || hasOverride(config))) {
        routes.unshift({ provider: TARGET_PROVIDER, entry: undefined })
      }
      return routes
    } catch {
      // Discovery failures cannot silently reroute a previously intercepted
      // OpenAI request to its native adapter or another credential plane.
      return [{ provider: TARGET_PROVIDER, entry: undefined }]
    }
  }

  const inheritedProvider = async (route?: Route) => {
    // Resolve the same settings path used for eligibility, on every request.
    try {
      const entry = route?.entry ?? ctx.llm.listConfigurableProviders?.().find((provider) => provider.provider === TARGET_PROVIDER)
      if (!entry) return {}
      const profile = route?.profile ?? routeProfile(entry)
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

  const runtimeSync = () => ({
    transport: state.transport ?? configuredTransport(config),
    fast: state.fast,
  })

  /** Live settings plus the effective transport; the inherited endpoint and
   * credential resolve asynchronously through the DSH services. */
  const runtime = async (route?: Route, toggles = runtimeSync()) => {
    const providerId = route?.provider ?? TARGET_PROVIDER
    const provider = hasOverride(config) ? {} : await inheritedProvider(route)
    const settings = { ...resolveSettings(config, provider, providerId), fast: toggles.fast }
    return { settings, transport: toggles.transport }
  }

  const publicState = async (): Promise<PublicState> => {
    const routes = eligibleRoutes()
    const providers = await Promise.all(routes.map(async (route) => {
      const { settings } = await runtime(route)
      return {
        provider: route.provider,
        endpoint: { baseURL: settings.configurationError ? '' : settings.baseURL, hasKey: settings.apiKey.length > 0 },
      }
    }))
    const defaultRoute = providers.find((route) => route.provider === TARGET_PROVIDER) ?? providers[0]
    let endpoint = defaultRoute?.endpoint
    if (!endpoint) {
      const { settings } = await runtime()
      endpoint = { baseURL: settings.configurationError ? '' : settings.baseURL, hasKey: settings.apiKey.length > 0 }
    }
    const { transport } = runtimeSync()
    let providerAvailable = true
    try {
      providerAvailable = ctx.llm.listProviders().some((provider) => provider.id === TARGET_PROVIDER)
    } catch {
      /* optional metadata */
    }
    // A blank session has no model-selection projection yet; the composer then shows the
    // default model, so the client falls back to this provider id (and nothing else).
    let defaultProvider = null
    let defaultModel = null
    try {
      const selection = ctx.get('agentDefaultModel')?.currentSelection()
      if (typeof selection?.provider === 'string') defaultProvider = selection.provider
      if (typeof selection?.model === 'string') defaultModel = selection.model
    } catch {
      /* optional service */
    }
    return {
      provider: TARGET_PROVIDER,
      transport,
      fast: state.fast,
      endpoint,
      providerAvailable,
      defaultProvider,
      defaultModel,
      providers,
    }
  }

  return { eligibleRoutes, runtimeSync, runtime, publicState }
}
