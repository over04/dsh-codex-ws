import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm'
import type { HostContext } from './context.ts'
import { configuredTransport, resolveSettings, hasOverride, TARGET_PROVIDER } from './config.ts'
import { eligibleProviderRoutes, type Route } from './providers.ts'
import { record, type Fields, type PublicState, type Transport } from '../shared/contracts.ts'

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
      const routes = typeof ctx.llm.listConfigurableProviders === 'function' ? eligibleProviderRoutes(
        ctx.llm.listConfigurableProviders(),
        registered,
        (entry) => routeProfile(entry, namespaces),
      ) : []
      // Preserve the legacy intercept for the built-in OpenAI route even in
      // compositions which do not expose a settings/configurable directory.
      if (!routes.some((route) => route.provider === TARGET_PROVIDER) &&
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
      let profile: Fields = {}
      try {
        profile = routeProfile(entry)
      } catch {
        /* settings service unavailable: fall back to the catalog default */
      }
      const baseURL = typeof profile.baseURL === 'string' ? profile.baseURL.trim() : ''
      const reference = typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : ''
      let apiKey = ''
      if (reference) {
        // Bare `ctx.credentials` throws on the Cordis context proxy when the
        // service is not in this plugin's inject list ("cannot get property
        // without inject"); ctx.get is the supported inject-free accessor and
        // matches how llm-pi-ai itself reaches the credentials service.
        let credentials
        try {
          credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
        } catch {
          /* this composition mounts no credential plane */
        }
        try {
          const resolved = credentials === undefined ? undefined : await credentials.resolve?.(reference)
          if (typeof resolved?.value === 'string') apiKey = resolved.value.trim()
        } catch {
          /* an unresolvable reference surfaces as the inherited-mode error */
        }
        if (apiKey.length === 0) {
          // Ambient fallback mirrors the adapter: the launch-environment
          // snapshot (process / project .env / user .env layers), with raw
          // process.env as the last resort for compositions without either.
          let ambient
          try {
            const environment = typeof ctx.get === 'function' ? ctx.get('launchEnvironment') : undefined
            ambient = environment?.get?.(reference)?.value
          } catch {
            /* optional service */
          }
          apiKey = (typeof ambient === 'string' ? ambient : process.env[reference] ?? '').trim()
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
  const runtime = async (route?: Route) => {
    const providerId = route?.provider ?? TARGET_PROVIDER
    const provider = hasOverride(config) ? {} : await inheritedProvider(route)
    const settings = { ...resolveSettings(config, provider, providerId), fast: state.fast }
    return { settings, transport: state.transport ?? settings.transport }
  }

  const publicState = async (): Promise<PublicState> => {
    const routes = eligibleRoutes()
    const providers = await Promise.all(routes.map(async (route) => {
      const { settings } = await runtime(route)
      return {
        provider: route.provider,
        endpoint: { baseURL: settings.baseURL, hasKey: settings.apiKey.length > 0 },
      }
    }))
    const defaultRoute = providers.find((route) => route.provider === TARGET_PROVIDER) ?? providers[0]
    let endpoint = defaultRoute?.endpoint
    if (!endpoint) {
      const { settings } = await runtime()
      endpoint = { baseURL: settings.baseURL, hasKey: settings.apiKey.length > 0 }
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

  return { eligibleRoutes, routeProfile, runtimeSync, runtime, publicState }
}
