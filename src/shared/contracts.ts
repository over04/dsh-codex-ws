export type Fields = Record<string, unknown>

export function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function record(value: unknown): Fields {
  return isRecord(value) ? value : {}
}

export const TRANSPORTS = ['auto', 'websocket', 'sse'] as const
export type Transport = typeof TRANSPORTS[number]
export type ActiveTransport = Exclude<Transport, 'auto'>
export function isTransport(value: unknown): value is Transport {
  return TRANSPORTS.some(mode => mode === value)
}

export const FAST_MODES = ['disabled', 'fast', 'ultrafast'] as const
export type FastMode = typeof FAST_MODES[number]
export function isFastMode(value: unknown): value is FastMode {
  return FAST_MODES.some(mode => mode === value)
}

export interface Preferences {
  enabled: boolean
  transport: Transport
  fast: FastMode
  remoteCompact: boolean
}

export interface ProviderState extends Preferences {
  provider: string
}

export function isProviderState(value: unknown): value is ProviderState {
  return isRecord(value) && typeof value.provider === 'string' && value.provider.trim() !== '' &&
    typeof value.enabled === 'boolean' &&
    isTransport(value.transport) && isFastMode(value.fast) && typeof value.remoteCompact === 'boolean'
}
