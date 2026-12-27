import type { HostContext, PresetAgent, StartupAssembly } from './context.ts'
import type { createRuntime } from './runtime.ts'
import type { registerStateRoute } from './state.ts'
import { record, samePreferences } from '../shared/contracts.ts'
import { buildCreateBody, systemText } from '../features/responses.ts'
import { prewarmSession } from '../features/transport.ts'

// Ask the same scoped registry as the loop. Never append the proposed updates or
// send runtime contexts, inbox entries, attachments or a restored transcript.
function developerPrefix(assembly: StartupAssembly) {
  if (assembly.systemUpdates) {
    const updates = assembly.systemUpdates(false)
    if (updates.length !== 1 || updates[0].message.role !== 'system') return
    return systemText(updates[0].message.content)
  }
  // DSH 0.2 supplied sections rather than systemUpdates. Do not guess unresolved variables.
  return assembly.sections.map(({ text, interpolate }) => interpolate === false ? text :
    text.replace(/\{\{([^{}]*)\}\}/g, (_, name: string) => {
      const value = assembly.variables[name]
      if (!/^[a-z][a-z0-9_]*$/.test(name) || !Object.hasOwn(assembly.variables, name) || typeof value !== 'string') {
        throw new Error('Unresolved startup prompt variable')
      }
      return value
    })).filter(Boolean).join('\n\n')
}

export async function prepareStartup(ctx: HostContext, config: unknown, state: ReturnType<typeof registerStateRoute>,
  runtime: ReturnType<typeof createRuntime>['runtime'], agent: PresetAgent, signal: AbortSignal) {
  const { session } = agent
  const sessionId = session?.id
  if (record(config).prewarm === false || !sessionId || session.requestHeader?.()) return
  const selection = agent.model?.current()
  if (!selection) return
  const { provider, model } = selection
  const prefs = state.preferences(provider)
  if (!prefs.enabled || prefs.transport !== 'auto') return
  const route = state.routes().find(candidate => candidate.provider === provider)
  const prompt = ctx.get?.('systemPrompt')
  if (!route || !prompt || route.profile.cacheRetention === 'none') return
  const idle = () => {
    const current = agent.model?.current()
    return !signal.aborted && agent.status === 'idle' && !agent.inbox?.nextTurn.length && !agent.inbox?.nextStep.length &&
      !session.requestHeader?.() && current?.provider === provider && current.model === model &&
      current.reasoningEffort === selection.reasoningEffort && samePreferences(state.preferences(provider), prefs, model) &&
      !state.persistent(route, sessionId, model)
  }
  if (!idle()) return
  // The older registry filters conditional tools through a disposable step snapshot.
  // The newer registry projects scoped declarations directly outside a live step.
  const assemble = async () => {
    const toolSet = await ctx.get('tools')?.resolve?.({ agent, modelSelection: selection, signal })
    try {
      if (!idle()) return
      return await prompt.assemble({ agent, session, scope: agent, modelSelection: selection, signal, toolSet })
    } finally { toolSet?.dispose() }
  }
  const maxTokens = agent.options?.maxTokens
  const [assembly, prepared, { settings, transport }] = await Promise.all([
    assemble(),
    ctx.llm.prepareCall({ ...selection, ...(maxTokens === undefined ? {} : { maxTokens }) }, signal),
    runtime(route, prefs, false, model),
  ])
  if (!assembly || !idle() || settings.configurationError) return
  const system = developerPrefix(assembly)
  if (!system) return
  // Match projectOptions(): strip deferLoading so Turn 1 and prewarm emit identical tool schemas.
  const tools = assembly.tools.map(tool => {
    if (tool?.deferLoading !== true) return tool
    const { deferLoading: _deferLoading, ...rest } = tool
    return rest
  })
  const request = buildCreateBody(settings, { ...prepared.config, sessionId, system, messages: [], tools },
    { transport, profile: route.profile })
  await prewarmSession(settings, { ...request, provider, sessionId, signal }, idle)
}
