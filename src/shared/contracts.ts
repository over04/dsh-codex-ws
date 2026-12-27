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

export const CACHE_TTLS = ['default', '30m', '12h'] as const
export type CacheTtl = typeof CACHE_TTLS[number]
export function isCacheTtl(value: unknown): value is CacheTtl {
  return CACHE_TTLS.some(ttl => ttl === value)
}

export interface ResponseTiming {
  elapsedMs: number; firstMs?: number; outputTokens?: number; generationMs?: number; engineFirstMs?: number
}
export type TimingListener = (timing: ResponseTiming | null) => void
export type RecoveryNotice = { kind: 'network' | 'fallback' | 'buffering' } | { kind: 'retry'; attempt: number; limit: number }
export type RecoveryListener = (notice: RecoveryNotice | null) => void

export interface Preferences {
  cacheTtl?: CacheTtl
  enabled: boolean
  transport: Transport
  fast: FastMode
  remoteCompact: boolean
  responsesLite: boolean | 'auto'
  asyncCompact?: boolean
  asyncCompactPercent?: number
  steering?: boolean
  postTurnCompactPercent?: number
}

export function isPostTurnPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
}

export function isAsyncCompactPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100
}

export const MODEL_PRESETS = ['third-party', 'standard', 'lite-low', 'lite-medium', 'lite-low-basic', 'lite-detailed'] as const
export type ModelPreset = typeof MODEL_PRESETS[number]
export function isModelPreset(value: unknown): value is ModelPreset {
  return MODEL_PRESETS.some(preset => value === preset)
}

export function modelPreset(row: Pick<ProviderState, 'modelPresets'> | undefined, model: string): ModelPreset {
  const entries = row?.modelPresets
  return entries && Object.hasOwn(entries, model) && isModelPreset(entries[model]) ? entries[model] : 'third-party'
}

export interface ProviderState extends Preferences {
  modelPresets?: Record<string, ModelPreset>
  provider: string
  /** Opt-in only. Older settings and an empty set both mean no model is allowed. */
  persistentModels?: string[]
  /** Model input capabilities are opt-in, independent of the model name and URL. */
  videoModels?: Record<string, boolean>
  /** Derived from the active channel, never persisted as a preference. */
  cacheDisabled?: true
}

export type PreferencePatch = (Partial<Preferences> & { resetModelPresets?: true }) |
  { model: string; modelPreset: ModelPreset } |
  { model: string; allowPersistent: boolean } | { model: string; allowVideo: boolean }

export function allowsVideo(row: ProviderState | undefined, model: string): boolean {
  return !!row?.enabled && validId(model) && !!row.videoModels &&
    Object.hasOwn(row.videoModels, model) && row.videoModels[model] === true
}

export const VIDEO_MAX_BYTES = 512 * 1024 ** 2

// Codex TUI sidebar_file.rs recognises these containers; MIME subtypes are not filenames.
const videoTypes = new Map([
  ['mp4', 'video/mp4'], ['mov', 'video/quicktime'], ['webm', 'video/webm'],
  ['mkv', 'video/x-matroska'], ['m4v', 'video/x-m4v'], ['avi', 'video/x-msvideo'],
])
export const videoFormats = [...videoTypes.keys()].map(ext => ext.toUpperCase()).join('、')

export function videoType(name: string) {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? undefined : videoTypes.get(name.slice(dot + 1).toLowerCase())
}

export interface VideoRead { message: string; index: number; name: string; start: number; end: number }
export function isVideoRead(value: unknown): value is VideoRead {
  if (!isRecord(value)) return false
  const { message, index, name, start, end } = value
  return validId(message) && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 &&
    validId(name) && !!videoType(name) &&
    typeof start === 'number' && start >= 0 && typeof end === 'number' && end > start && Number.isFinite(end)
}

export function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)
}

export function allowsPersistent(row: ProviderState | undefined, model: string) {
  return row?.enabled === true && row.persistentModels?.includes(model) === true
}

export function isProviderState(value: unknown): value is ProviderState {
  return isRecord(value) && typeof value.provider === 'string' && value.provider.trim() !== '' &&
    typeof value.enabled === 'boolean' &&
    (value.asyncCompact === undefined || typeof value.asyncCompact === 'boolean') &&
    (value.asyncCompactPercent === undefined || isAsyncCompactPercent(value.asyncCompactPercent)) &&
    (value.steering === undefined || typeof value.steering === 'boolean') &&
    (value.postTurnCompactPercent === undefined || isPostTurnPercent(value.postTurnCompactPercent)) &&
    (value.cacheTtl === undefined || isCacheTtl(value.cacheTtl)) &&
    (value.modelPresets === undefined || (isRecord(value.modelPresets) &&
      Object.entries(value.modelPresets).every(([key, preset]) => validId(key) && isModelPreset(preset)))) &&
    (value.cacheDisabled === undefined || value.cacheDisabled === true) &&
    (value.videoModels === undefined || (isRecord(value.videoModels) &&
      Object.entries(value.videoModels).every(([key, flag]) => validId(key) && typeof flag === 'boolean'))) &&
    (value.persistentModels === undefined || (Array.isArray(value.persistentModels) && value.persistentModels.every(validId))) &&
    isTransport(value.transport) && isFastMode(value.fast) && typeof value.remoteCompact === 'boolean' &&
    (value.responsesLite === 'auto' || typeof value.responsesLite === 'boolean')
}
