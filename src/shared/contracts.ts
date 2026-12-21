export type Fields = Record<string, unknown>

export function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function record(value: unknown): Fields {
  return isRecord(value) ? value : {}
}

export const TRANSPORTS = ['websocket', 'sse', 'auto'] as const
export type Transport = typeof TRANSPORTS[number]
export function isTransport(value: unknown): value is Transport {
  return TRANSPORTS.some(mode => mode === value)
}

export const GPT_MODEL = /(^|\/)gpt(?:-|\d|$)/i
export function isGptModel(model: unknown) {
  return typeof model === 'string' && GPT_MODEL.test(model)
}

export interface ToggleState {
  transport: Transport
  fast: boolean
}

export interface Endpoint {
  baseURL: string
  hasKey: boolean
}

export interface PublicState extends ToggleState {
  provider: string
  endpoint: Endpoint
  providerAvailable: boolean
  defaultProvider: string | null
  defaultModel: string | null
  providers: { provider: string; endpoint: Endpoint }[]
}
