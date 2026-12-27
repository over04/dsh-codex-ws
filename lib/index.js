// 由 npm run build 从 TypeScript 生成。

// src/shared/contracts.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function record(value) {
  return isRecord(value) ? value : {};
}
var TRANSPORTS = ["auto", "websocket", "sse"];
function isTransport(value) {
  return TRANSPORTS.some((mode) => mode === value);
}
var FAST_MODES = ["disabled", "fast", "ultrafast"];
function isFastMode(value) {
  return FAST_MODES.some((mode) => mode === value);
}
var CACHE_TTLS = ["default", "30m", "12h"];
function isCacheTtl(value) {
  return CACHE_TTLS.some((ttl) => ttl === value);
}
function samePreferences(a, b, model) {
  return a === b || a.enabled === b.enabled && a.transport === b.transport && a.cacheTtl === b.cacheTtl && a.steering === b.steering && a.remoteCompact === b.remoteCompact && a.asyncCompact === b.asyncCompact && a.asyncCompactPercent === b.asyncCompactPercent && a.postTurnCompactPercent === b.postTurnCompactPercent && a.modelSettings?.[model] === b.modelSettings?.[model] && allowsVideo(a, model) === allowsVideo(b, model) && allowsPersistent(a, model) === allowsPersistent(b, model);
}
function isPostTurnPercent(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}
function isAsyncCompactPercent(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 100;
}
var EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
var MODEL_DEFAULTS = {
  responsesLite: false,
  fast: "disabled",
  effort: "default",
  summary: "auto",
  verbosity: "default"
};
function isEffort(value) {
  return EFFORTS.some((level) => level === value);
}
function isModelSettingsPatch(value) {
  if (!isRecord(value) || !Object.keys(value).length) return false;
  return Object.entries(value).every(([key, item]) => {
    switch (key) {
      case "responsesLite":
        return typeof item === "boolean";
      case "fast":
        return isFastMode(item);
      case "effort":
        return item === "default" || isEffort(item);
      case "summary":
        return item === "auto" || item === "none" || item === "concise" || item === "detailed";
      case "verbosity":
        return item === "default" || item === "low" || item === "medium" || item === "high";
      default:
        return false;
    }
  });
}
function modelEfforts(row, model) {
  const levels = row.modelEfforts;
  return levels && Object.hasOwn(levels, model) ? levels[model] : EFFORTS;
}
function modelSettings(row, model) {
  const entries = row.modelSettings;
  const settings = { ...MODEL_DEFAULTS };
  if (entries && Object.hasOwn(entries, model)) Object.assign(settings, entries[model]);
  if (settings.effort !== "default" && !modelEfforts(row, model).includes(settings.effort)) settings.effort = "default";
  return settings;
}
function allowsVideo(row, model) {
  return !!row?.enabled && validId(model) && !!row.videoModels && Object.hasOwn(row.videoModels, model) && row.videoModels[model] === true;
}
var VIDEO_MAX_BYTES = 512 * 1024 ** 2;
var videoTypes = /* @__PURE__ */ new Map([
  ["mp4", "video/mp4"],
  ["mov", "video/quicktime"],
  ["webm", "video/webm"],
  ["mkv", "video/x-matroska"],
  ["m4v", "video/x-m4v"],
  ["avi", "video/x-msvideo"]
]);
var videoFormats = [...videoTypes.keys()].map((ext) => ext.toUpperCase()).join("、");
function videoType(name2) {
  const dot = name2.lastIndexOf(".");
  return dot < 0 ? void 0 : videoTypes.get(name2.slice(dot + 1).toLowerCase());
}
function isVideoRead(value) {
  if (!isRecord(value)) return false;
  const { message, index, name: name2, start, end } = value;
  return validId(message) && typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && validId(name2) && !!videoType(name2) && typeof start === "number" && start >= 0 && typeof end === "number" && end > start && Number.isFinite(end);
}
function validId(value) {
  return typeof value === "string" && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}
function allowsPersistent(row, model) {
  return row?.enabled === true && row.persistentModels?.includes(model) === true;
}
function isProviderState(value) {
  return isRecord(value) && typeof value.provider === "string" && value.provider.trim() !== "" && typeof value.enabled === "boolean" && (value.asyncCompact === void 0 || typeof value.asyncCompact === "boolean") && (value.asyncCompactPercent === void 0 || isAsyncCompactPercent(value.asyncCompactPercent)) && (value.steering === void 0 || typeof value.steering === "boolean") && (value.postTurnCompactPercent === void 0 || isPostTurnPercent(value.postTurnCompactPercent)) && (value.cacheTtl === void 0 || isCacheTtl(value.cacheTtl)) && (value.modelSettings === void 0 || isRecord(value.modelSettings) && Object.entries(value.modelSettings).every(([key, settings]) => validId(key) && isModelSettingsPatch(settings))) && (value.modelEfforts === void 0 || isRecord(value.modelEfforts) && Object.entries(value.modelEfforts).every(([key, levels]) => validId(key) && Array.isArray(levels) && levels.every(isEffort))) && (value.cacheDisabled === void 0 || value.cacheDisabled === true) && (value.videoModels === void 0 || isRecord(value.videoModels) && Object.entries(value.videoModels).every(([key, flag]) => validId(key) && typeof flag === "boolean")) && (value.persistentModels === void 0 || Array.isArray(value.persistentModels) && value.persistentModels.every(validId)) && isTransport(value.transport) && typeof value.remoteCompact === "boolean";
}

// src/features/wire.ts
function serializeRequest(body, websocket) {
  const { model, service_tier, previous_response_id, input, stream, type, ...rest } = body;
  return JSON.stringify({
    ...websocket ? { type: "response.create" } : {},
    model,
    stream: true,
    service_tier,
    ...websocket ? { previous_response_id } : {},
    input,
    ...rest
  });
}
function parseEvent(text2) {
  const data = JSON.parse(text2);
  if (!isRecord(data) || typeof data.type !== "string" || !data.type) throw Error("missing Responses event type");
  return { ...data, type: data.type };
}
function terminalType(event) {
  switch (event.type) {
    case "response.completed":
    case "response.done": {
      const response = record(event.response);
      if (response.error) return "failed";
      switch (response.status) {
        case "incomplete":
          return "incomplete";
        case "cancelled":
        case "canceled":
          return "cancelled";
        case void 0:
        case "completed":
          return "completed";
        default:
          return "failed";
      }
    }
    case "response.incomplete":
      return "incomplete";
    case "response.cancelled":
    case "response.canceled":
      return "cancelled";
    case "response.failed":
    case "error":
      return "failed";
  }
}
function eventError(event) {
  return record(event.type === "error" ? event.error ?? event : record(event.response).error);
}
function eventUsage(event) {
  const response = record(event.response);
  return response.usage ?? event.usage ?? record(event.error).usage ?? record(response.error).usage;
}
function hasPayload(value) {
  const output = value.output;
  return value.usage != null || value.delta != null || value.item != null || value.part != null || value.output_text != null || value.output_index != null || output != null && (!Array.isArray(output) || output.length > 0);
}
var isRateLimit = (type) => type === "codex.rate_limits" || type === "rate_limits.updated";
var isResponseMetadata = (type) => type === "response.metadata" || type === "codex.response.metadata";
var isLifecycle = (type) => type === "response.created" || type === "response.in_progress" || type === "response.queued";
function hasResponseWork(event) {
  const response = record(event.response);
  if (hasPayload(event) || hasPayload(response) || hasPayload(record(event.error)) || hasPayload(record(response.error))) return true;
  if (event.type === "responsesapi.websocket_timing" || event.safety_buffering != null) return false;
  if (isResponseMetadata(event.type)) {
    if (["safety_buffering", "safety_buffering_released"].includes(String(record(event.metadata).type))) return false;
    return !isRecord(event.headers) || Object.keys(event).some((key) => !["type", "headers", "sequence_number", "response_id", "stream_id"].includes(key));
  }
  return !isRateLimit(event.type) && !isLifecycle(event.type) && !terminalType(event);
}
function failureStatus(event) {
  const error = eventError(event);
  const raw = Number(event.status ?? event.status_code ?? error.status ?? error.status_code);
  return Number.isInteger(raw) && raw >= 400 && raw < 600 ? raw : void 0;
}
function nonempty(value) {
  return typeof value === "string" && value.trim() ? value : void 0;
}

// src/features/replay.ts
import { createHash } from "node:crypto";
function endpoint(route) {
  return createHash("sha256").update(route.baseURL ?? "").digest("hex");
}
function messagePhase(value) {
  return value === "commentary" || value === "partial_answer" || value === "final_answer" ? value : void 0;
}
function isTimingItem(item) {
  return item.type === "reasoning_deadline" || item.type === "current_time_reminder" || item.type === "clock_call" || item.type === "clock_call_output";
}
function timingItem(item) {
  const { type, deadline, reason, current_time, call_id, output } = item;
  const id = nonempty(item.id);
  const base = id ? { type, id } : { type };
  if (type === "reasoning_deadline" && nonempty(deadline)) {
    return { ...base, deadline, ...nonempty(reason) ? { reason } : {} };
  }
  if (type === "current_time_reminder" && nonempty(current_time)) return { ...base, current_time };
  if (type === "clock_call" && nonempty(call_id)) return { ...base, call_id };
  if (type === "clock_call_output" && nonempty(call_id) && typeof output === "string") return { ...base, call_id, output };
}
function replayTiming(value) {
  return Array.isArray(value) ? value.flatMap((item) => timingItem(record(item)) ?? []) : [];
}
function assistantText(text2, phase) {
  const valid = messagePhase(phase);
  return { type: "message", role: "assistant", content: [{ type: "output_text", text: text2 }], ...valid ? { phase: valid } : {} };
}
function reasoningItem(item) {
  if (item.type !== "reasoning" || !nonempty(item.encrypted_content)) return;
  const summary = Array.isArray(item.summary) ? item.summary.flatMap((part) => isRecord(part) && part.type === "summary_text" && typeof part.text === "string" ? [{ type: "summary_text", text: part.text }] : []) : [];
  return { type: "reasoning", summary, encrypted_content: item.encrypted_content };
}
function validArguments(value) {
  if (typeof value !== "string") return false;
  try {
    return isRecord(JSON.parse(value));
  } catch {
    return false;
  }
}
function wireCallId(id) {
  return id.replace(/\|fc_[\w-]+$/, "");
}
function replayEnvelope(route, blocks, responseId, calls2) {
  return {
    response: {
      // Override data belongs only to the override endpoint. Native pi-ai degrades it to neutral history.
      kind: route.source === "plugin" ? "codex-ws" : "pi-ai",
      version: 2,
      api: "openai-responses",
      provider: route.provider,
      model: route.model,
      endpoint: endpoint(route),
      stopReason: calls2 ? "toolUse" : "stop",
      ...nonempty(responseId) ? { responseId } : {}
    },
    blocks
  };
}
function replayBlocks(source, route, blocks) {
  if (!isRecord(source) || source.provider !== route.provider || source.model !== route.model) return [];
  const envelope = record(source.replayState);
  const response = record(envelope.response);
  if (response.kind !== (route.source === "plugin" ? "codex-ws" : "pi-ai") || response.version !== 2 || response.provider !== route.provider || response.model !== route.model || response.api !== "openai-responses" || (response.endpoint !== void 0 || route.source === "plugin") && response.endpoint !== endpoint(route) || !Array.isArray(envelope.blocks) || envelope.blocks.length !== blocks.length || !envelope.blocks.every((value, i) => isRecord(value) && value.type === blocks[i].type)) return [];
  return envelope.blocks.map(record);
}
function readSignature(value) {
  if (typeof value !== "string") return {};
  try {
    return record(JSON.parse(value));
  } catch {
    return {};
  }
}

// src/features/continuation.ts
import { createHash as createHash2, createHmac } from "node:crypto";
function canonical(value) {
  const wire = JSON.parse(JSON.stringify(value));
  const sort = (v) => Array.isArray(v) ? v.map(sort) : isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v;
  return JSON.stringify(sort(wire));
}
function poolKey(settings, sessionId, provider, purpose, affinity) {
  return createHash2("sha256").update(JSON.stringify([settings.source, settings.wsUrl, settings.apiKey, sessionId, provider, purpose, affinity])).digest("hex");
}
function configFingerprint(body) {
  const { input, client_metadata, stream_options, ...config } = body;
  return fingerprint(config);
}
var fingerprint = (value) => createHash2("sha256").update(canonical(value)).digest("hex");
function answerBinding(settings, provider, body, responseId, content, blocks) {
  const { input, stream: _stream, ...config } = body;
  const mac = createHmac("sha256", settings.apiKey);
  mac.update(canonical(["codex-ws/manual/v1", provider, settings.source, settings.baseURL, config, responseId, content, blocks]));
  for (const item of input) mac.update(canonical(item));
  return mac.digest("hex");
}
function completedSegment(event, done) {
  const response = record(event.response);
  const interrupted2 = terminalType(event) === "incomplete" && record(response.incomplete_details).reason === "interrupted";
  if (response.error || !interrupted2 && terminalType(event) !== "completed") return;
  const output = interrupted2 || done.length ? done : response.output ?? [];
  return { ...response, id: nonempty(response.id), status: "completed", output };
}
function projectCompletedOutput(response) {
  if (!isRecord(response) || !Array.isArray(response.output) || response.error || response.status !== void 0 && response.status !== "completed") return null;
  const result = [];
  const calls2 = /* @__PURE__ */ new Set();
  for (const item of response.output) {
    if (!isRecord(item) || item.status && item.status !== "completed") return null;
    if (isTimingItem(item)) {
      const timing = timingItem(item);
      if (!timing) return null;
      result.push(timing);
    } else if (item.type === "reasoning") {
      const reasoning = reasoningItem(item);
      if (reasoning) result.push(reasoning);
    } else if (item.type === "message") {
      if (item.role !== "assistant" || !Array.isArray(item.content)) return null;
      for (const part of item.content) {
        if (!isRecord(part) || part.type !== "output_text" || typeof part.text !== "string") return null;
        if (part.text) result.push(assistantText(part.text, item.phase));
      }
    } else if (item.type === "function_call") {
      const id = nonempty(item.call_id);
      if (!id || calls2.has(id) || !nonempty(item.name) || !validArguments(item.arguments)) return null;
      const namespace = nonempty(item.namespace);
      calls2.add(id);
      result.push({ type: "function_call", call_id: id, name: item.name, ...namespace ? { namespace } : {}, arguments: item.arguments });
    } else return null;
  }
  return result;
}
function commitContinuation(body, response, sessionId) {
  if (!sessionId || !isRecord(response) || typeof response.id !== "string" || !response.id.trim() || !Array.isArray(body.input)) return null;
  if (body.input.at(-1)?.type === "compaction_trigger") return null;
  const output = projectCompletedOutput(response);
  if (output === null) return null;
  return {
    sessionId,
    responseId: response.id,
    fingerprint: configFingerprint(body),
    inputLength: body.input.length,
    prefix: [...body.input, ...output].map(fingerprint)
  };
}
function matchesCompactPrefix(body, state) {
  const length = body.input.length - 1;
  return !!state && !!body.prompt_cache_key && body.input.at(-1)?.type === "compaction_trigger" && length > 0 && length <= state.prefix.length && configFingerprint(body) === state.fingerprint && body.input.slice(0, length).every((item, i) => fingerprint(item) === state.prefix[i]);
}
function continuationBody(body, state, sessionId) {
  if (!sessionId || state?.sessionId !== sessionId || !Array.isArray(body.input) || body.input.at(-1)?.type === "compaction_trigger" && !body.prompt_cache_key || body.input.length < state.prefix.length || configFingerprint(body) !== state.fingerprint) return body;
  if (!state.prefix.every((item, i) => fingerprint(body.input[i]) === item)) return body;
  if (body.input.slice(state.prefix.length).some((item) => item.type === "compaction")) return body;
  return { ...body, previous_response_id: state.responseId, input: body.input.slice(state.prefix.length) };
}
function missingPreviousResponse(event) {
  const error = eventError(event);
  const status = failureStatus(event);
  if (status && ![400, 404, 410, 422].includes(status)) return false;
  const code = error.code ?? event.code;
  if (code === "previous_response_not_found" || code === "previous_response_id_not_found") return true;
  if (code != null && code !== "invalid_request_error" && code !== "invalid_request") return false;
  const message = nonempty(error.message) ?? "";
  if (error.param === "previous_response_id" && /not found|does not exist|unknown|expired/i.test(message)) return true;
  return status === 400 && error.param == null && message === "Previous response was not found. Retrying the full request.";
}

// src/host/config.ts
import { readFileSync } from "node:fs";
var SCHEMA = {
  uid: 62,
  refs: {
    2: { type: "string", meta: { default: "" } },
    5: { type: "string", meta: { role: "secret", default: "" } },
    7: { type: "string", meta: { default: "" } },
    9: { type: "string", meta: { default: "" } },
    17: { type: "number", meta: { min: 1e4, max: 2147483647, default: 3e5 } },
    19: { type: "number", meta: { min: 1e3, max: 12e4, default: 15e3 } },
    21: { type: "number", meta: { min: 0, max: 100, default: 5 } },
    22: { type: "boolean", meta: { default: true } },
    23: { type: "number", meta: { min: 0, max: 100, default: 4 } },
    24: { type: "boolean", meta: { default: true } },
    62: {
      type: "object",
      meta: { default: {} },
      dict: {
        baseURL: 2,
        apiKey: 5,
        apiKeyEnv: 7,
        envFile: 9,
        streamIdleTimeoutMs: 17,
        connectTimeoutMs: 19,
        streamMaxRetries: 21,
        requestMaxRetries: 23,
        unboundedConnectionRetries: 24,
        prewarm: 22
      }
    }
  }
};
function inlineNode(uid, refs) {
  const ref = refs[uid];
  const node = { type: ref.type, meta: ref.meta };
  if (ref.dict) node.dict = Object.fromEntries(Object.entries(ref.dict).map(([key, value]) => [key, inlineNode(value, refs)]));
  if (ref.inner !== void 0) node.inner = inlineNode(ref.inner, refs);
  return node;
}
var Config = {
  ...SCHEMA,
  type: "object",
  dict: inlineNode(SCHEMA.uid, SCHEMA.refs).dict,
  meta: { default: {} },
  toJSON() {
    return SCHEMA;
  },
  "~standard": {
    version: 1,
    vendor: "dsh-codex-ws",
    validate(value) {
      return { value: record(value) };
    }
  }
};
var TARGET_PROVIDER = "openai";
function text(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}
function clampInt(value, fallback, min, max) {
  const n = typeof value === "number" ? value : Number(value);
  if (value === "" || value === null || value === void 0 || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
function readEnvFile(file) {
  const result = /* @__PURE__ */ Object.create(null);
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return result;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') || value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    result[key] = value;
  }
  return result;
}
function hasOverride(config) {
  const cfg = record(config);
  return ["baseURL", "apiKey", "apiKeyEnv", "envFile"].some((key) => text(cfg[key]));
}
function configuredTransport(config) {
  const value = text(record(config).transport).toLowerCase();
  return isTransport(value) ? value : "sse";
}
function resolveSettings(config, provider = {}, providerId = TARGET_PROVIDER) {
  const cfg = record(config);
  const override = hasOverride(config);
  const apiKeyEnv = text(cfg.apiKeyEnv) || "OPENAI_API_KEY";
  const envFile = text(cfg.envFile);
  const fileEnv = override && envFile ? readEnvFile(envFile) : {};
  const baseURL = text(override ? cfg.baseURL : provider?.baseURL).replace(/\/+$/, "");
  const apiKey = override ? text(cfg.apiKey) || text(fileEnv[apiKeyEnv]) || (text(cfg.apiKeyEnv) ? text(process.env[apiKeyEnv]) : "") : text(provider?.apiKey);
  let configurationError = "";
  if (!baseURL || !apiKey) {
    configurationError = override ? "codex-ws: plugin overrides require both baseURL and an API key (apiKey, envFile or apiKeyEnv); DSH credentials are never mixed with overrides" : `codex-ws: DSH provider "${providerId}" endpoint or credential is unavailable — configure that channel in DSH settings (an API-key credential with baseURL), or supply a complete plugin override (baseURL and key together)`;
  } else if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    configurationError = "codex-ws: invalid API key format";
  } else {
    try {
      const url = new URL(baseURL);
      if (!/^https?:\/\//i.test(baseURL) || url.username || url.password || /[?#\\\s]/.test(baseURL)) throw new Error("invalid endpoint");
    } catch {
      configurationError = "codex-ws: baseURL must be an HTTP(S) URL without userinfo, query or fragment";
    }
  }
  return {
    configurationError,
    source: override ? "plugin" : "dsh",
    baseURL,
    sseUrl: baseURL.endsWith("/responses") ? baseURL : `${baseURL}/responses`,
    wsUrl: (baseURL.endsWith("/responses") ? baseURL : `${baseURL}/responses`).replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://"),
    apiKey,
    apiKeyEnv,
    transport: configuredTransport(config),
    streamIdleTimeoutMs: clampInt(cfg.streamIdleTimeoutMs, 3e5, 1e4, 2147483647),
    streamMaxRetries: Math.floor(clampInt(cfg.streamMaxRetries, 5, 0, 100)),
    requestMaxRetries: Math.floor(clampInt(cfg.requestMaxRetries, 4, 0, 100)),
    unboundedConnectionRetries: cfg.unboundedConnectionRetries !== false,
    prewarm: cfg.prewarm !== false,
    connectTimeoutMs: clampInt(cfg.connectTimeoutMs, 15e3, 1e3, 12e4)
  };
}

// src/host/providers.ts
function supportedRoute(entry, profile, registered, override) {
  if (!registered || !isRecord(profile)) return false;
  if (Object.keys(record(profile.headers)).length || entry.nativeAuth?.oauth === true) return false;
  if (profile.api !== "openai-responses" || entry.provider === "openai-codex") return false;
  const { settingsNs, settingsPath } = entry;
  if (!Array.isArray(settingsPath)) return false;
  if (settingsPath.length !== 0 && !(settingsNs === "llm-pi-ai" && settingsPath.length === 2 && settingsPath[0] === "providers" && settingsPath[1] === entry.provider)) return false;
  return override || typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv.trim().length > 0;
}
function eligibleProviderRoutes(entries, registeredProviders, profileAt, override = false) {
  const registered = new Set(
    (Array.isArray(registeredProviders) ? registeredProviders : []).map((provider) => provider?.id).filter((id) => typeof id === "string")
  );
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    if (typeof entry?.provider !== "string") return [];
    let profile;
    try {
      profile = profileAt(entry);
    } catch {
      return [];
    }
    if (!supportedRoute(entry, profile, registered.has(entry.provider), override)) return [];
    return [{ provider: entry.provider, entry, profile: record(profile) }];
  });
}

// src/host/runtime.ts
function createRuntime(ctx, config, socketPool) {
  const eligibleRoutes = () => {
    try {
      const namespaces = ctx.settings?.describe({ redactSecrets: true }) ?? [];
      const entries = ctx.llm.listConfigurableProviders?.() ?? [];
      return eligibleProviderRoutes(entries, ctx.llm.listProviders(), (entry) => {
        let value = namespaces.find((candidate) => candidate.ns === entry.settingsNs)?.value;
        for (const key of entry.settingsPath) value = record(value)[key];
        return value;
      }, hasOverride(config));
    } catch {
      return [];
    }
  };
  const inheritedProvider = async ({ entry, profile }) => {
    try {
      const baseURL = typeof profile.baseURL === "string" ? profile.baseURL.trim() : "";
      const reference = typeof profile.apiKeyEnv === "string" ? profile.apiKeyEnv.trim() : "";
      let apiKey = "";
      if (reference) {
        const credentials = ctx.get?.("credentials");
        if (credentials !== void 0) {
          const hit = await credentials.resolve(reference);
          if (typeof hit?.value === "string") apiKey = hit.value.trim();
        } else {
          const environment = ctx.get?.("launchEnvironment");
          const value = environment === void 0 ? process.env[reference] : environment.get(reference)?.value;
          if (typeof value === "string") apiKey = value.trim();
        }
      }
      return {
        baseURL: baseURL || (typeof entry.defaultBaseURL === "string" ? entry.defaultBaseURL.trim() : ""),
        apiKey
      };
    } catch {
      return {};
    }
  };
  const localClocks = /* @__PURE__ */ new Set();
  const liteDecisions = /* @__PURE__ */ new Map();
  const remember = (set, key) => () => {
    if (set.size >= 256) set.delete(set.values().next().value ?? "");
    set.add(key);
  };
  const resetStandardResponses = (provider, model) => {
    for (const [key, owner] of liteDecisions) {
      if (owner.provider === provider && owner.model === model) liteDecisions.delete(key);
    }
  };
  const runtime = async (route, prefs, persistent = false, model) => {
    const { transport, cacheTtl } = prefs;
    const provider = hasOverride(config) ? {} : await inheritedProvider(route);
    const settings = {
      ...resolveSettings(config, provider, route.provider),
      transport,
      cacheTtl,
      persistent,
      socketPool,
      ...model ? modelSettings(prefs, model) : MODEL_DEFAULTS
    };
    if (!model) return { settings, transport };
    const key = poolKey(settings, void 0, route.provider, void 0, model);
    const decision = liteDecisions.get(key) ?? { provider: route.provider, model, standard: false };
    if (settings.responsesLite && !liteDecisions.has(key)) {
      if (liteDecisions.size >= 256) liteDecisions.delete(liteDecisions.keys().next().value ?? "");
      liteDecisions.set(key, decision);
    }
    return {
      transport,
      settings: {
        ...settings,
        standardResponses: decision.standard,
        rememberStandardResponses: () => {
          decision.standard = true;
        },
        ...persistent ? { localClock: localClocks.has(key), rememberLocalClock: remember(localClocks, key) } : {}
      }
    };
  };
  return { eligibleRoutes, runtime, resetStandardResponses };
}

// src/features/transport.ts
import { randomUUID as randomUUID2 } from "node:crypto";

// src/features/lite.ts
import { createHash as createHash3 } from "node:crypto";
var RESPONSES_LITE_HEADER = "x-openai-internal-codex-responses-lite";
var WS_RESPONSES_LITE_METADATA_KEY = "ws_request_header_x_openai_internal_codex_responses_lite";
function usesResponsesLite(settings) {
  return settings.responsesLite === true && !settings.standardResponses;
}
function idByContent(thread, kind, content) {
  const namespace = createHash3("sha256").update(thread).digest().subarray(0, 16);
  const digest2 = createHash3("sha1").update(namespace).update(content, "utf8").digest().subarray(0, 16);
  digest2[6] = digest2[6] & 15 | 80;
  digest2[8] = digest2[8] & 63 | 128;
  const hex = digest2.toString("hex");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  return `${kind}_${uuid}`;
}
function additionalToolsItem(thread, declarations) {
  if (!declarations.length) return;
  const members = [];
  const toolsJson = [];
  let functionsIndex;
  for (const tool of declarations) {
    if (tool.type === "function") {
      functionsIndex ??= toolsJson.length;
      members.push(tool);
    } else {
      toolsJson.push(tool);
    }
  }
  if (functionsIndex !== void 0 && members.length) {
    toolsJson.splice(functionsIndex, 0, {
      type: "namespace",
      name: "functions",
      description: "",
      tools: members
    });
  }
  return {
    type: "additional_tools",
    ...thread ? { id: idByContent(thread, "at", JSON.stringify(toolsJson)) } : {},
    role: "developer",
    tools: toolsJson
  };
}
function hasAdditionalToolType(body, toolType) {
  return Array.isArray(body.input) && body.input.some((item) => item.type === "additional_tools" && Array.isArray(item.tools) && item.tools.some((tool) => record(tool).type === toolType));
}
var LiteRejected = class extends Error {
};
function liteRejected(body, message, status, param) {
  if (status && status !== 400 && status !== 422 || typeof message !== "string") return false;
  const text2 = typeof param === "string" && param ? `${param} ${message}` : message;
  if (!/(?:unsupported|not supported|invalid|unknown|unrecognized|not allowed|unexpected|extra_forbidden|unpermitted|not permitted)/i.test(text2)) return false;
  if (/responses[._ -]?lite/i.test(text2)) return true;
  const hasLite = body.input.some((item) => item.type === "additional_tools" || item.type === "function_call" && !!item.namespace) || record(body.reasoning).context === "all_turns" || Array.isArray(body.include) && body.include.includes("output.encrypted_content");
  return hasLite && /(?:additional_tools|output\.encrypted_content|reasoning\.context|all_turns|namespace)/i.test(text2);
}
function useStandardResponses(settings, error) {
  if (!(error instanceof LiteRejected) || settings.standardResponses) throw error;
  settings.rememberStandardResponses?.();
  return { ...settings, standardResponses: true };
}

// src/features/persistent.ts
var ClockRejected = class extends Error {
};
function clockRejected(body, message, status) {
  return (!status || status === 400 || status === 422) && typeof message === "string" && /\b(?:unsupported|unknown|unrecognized) tool type\s*:?\s*['"`]?clock\b/i.test(message) && (Array.isArray(body.tools) && body.tools.some((tool) => record(tool).type === "clock") || hasAdditionalToolType(body, "clock"));
}
function useLocalClock(settings, error) {
  if (!(error instanceof ClockRejected) || !settings.persistent || settings.localClock) throw error;
  settings.rememberLocalClock?.();
  return { ...settings, localClock: true };
}
var day = 864e5;
function readClock(value) {
  const { now, deadline, turn } = record(value);
  if (typeof now === "number" && typeof deadline === "number" && Number.isSafeInteger(now) && Number.isSafeInteger(deadline) && now > 0 && now <= deadline && deadline <= Math.min(now + day, 864e13)) {
    return { now, deadline, ...typeof turn === "string" ? { turn } : {} };
  }
}
var utc = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
function clockMessage(clock) {
  const text2 = `<persistent_mode>Work through the requested task thoroughly and verify the result before finishing. The deadline for this turn is ${utc(clock.deadline)}.</persistent_mode>
<current_time_reminder>It is ${utc(clock.now)}.</current_time_reminder>`;
  return { type: "message", role: "developer", content: [{ type: "input_text", text: text2 }] };
}
function sampleClock(body, previous, turn) {
  const now = Date.now();
  const deadline = previous && previous.turn === turn ? previous.deadline : now + day;
  if (now >= deadline) throw Object.assign(Error("Persistent 推理已到达本轮时限"), { code: "REASONING_DEADLINE_EXCEEDED" });
  const clock = { now, deadline, ...turn ? { turn } : {} };
  body.input.push(clockMessage(clock));
  return clock;
}
function codexClockBody(body) {
  const tools = Array.isArray(body.tools) ? body.tools.filter((tool) => record(tool).type !== "clock") : [];
  const input = body.input.flatMap((item) => {
    if (isTimingItem(item)) return [];
    if (item.type === "additional_tools" && Array.isArray(item.tools)) {
      const next = item.tools.filter((tool) => record(tool).type !== "clock");
      return next.length ? [{ ...item, tools: next }] : [];
    }
    return [item];
  });
  const hasTools = tools.length > 0 || input.some((item) => item.type === "additional_tools");
  return {
    ...body,
    input,
    reasoning: { effort: "disabled" },
    tools: tools.length ? tools : void 0,
    tool_choice: hasTools ? body.tool_choice : void 0
  };
}

// node_modules/@deepseek-ai/dsh-llm/src/attribution.ts
import { createRequire } from "node:module";
var { version } = createRequire(import.meta.url)("../package.json");
var PRODUCT = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+(?:\/[!#$%&'*+.^_`|~0-9A-Za-z-]+)?$/;
function launchSuffix() {
  const value = process.env.DSH_USER_AGENT_SUFFIX;
  if (value === void 0 || value === "") return void 0;
  if (!PRODUCT.test(value)) throw new Error(`DSH_USER_AGENT_SUFFIX must be an RFC 9110 product token; got ${JSON.stringify(value)}`);
  return value;
}
var APP_IDENTITY = {
  product: "deepseek-harness",
  version,
  url: "https://github.com/deepseek-ai/deepseek-harness",
  get suffix() {
    return launchSuffix();
  }
};
function userAgent(identity3 = APP_IDENTITY) {
  const base = `${identity3.product}/${identity3.version} (+${identity3.url})`;
  return identity3.suffix === void 0 ? base : `${base} ${identity3.suffix}`;
}
function attributionHeaders(identity3 = APP_IDENTITY) {
  return { "user-agent": userAgent(identity3) };
}

// package.json
var package_default = {
  name: "dsh-codex-ws",
  version: "0.0.1",
  description: "在 DSH 中按渠道配置 Codex 传输、缓存和远程压缩，按模型配置 Responses Lite、加速、推理和输出详略。",
  type: "module",
  main: "./lib/index.js",
  exports: {
    ".": "./lib/index.js",
    "./client": "./lib/client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./docs/icon.svg"
  },
  files: [
    "lib",
    "cordis.patch.yml",
    "locale/*.json",
    "docs/icon.svg",
    "docs/screenshots/*.webp",
    "screenshots.json",
    "README.md",
    "docs/compatibility.md"
  ],
  scripts: {
    test: "node --test tests/*.test.mjs",
    typecheck: "tsc --noEmit",
    build: "npm run typecheck && node scripts/build.ts",
    check: "npm run build && npm test && node scripts/check.ts"
  },
  dsh: {
    bundle: {
      patch: "./cordis.patch.yml"
    },
    client: {
      platform: "web",
      immediately: true,
      inject: [
        "@deepseek-ai/dsh-client-ui-conversation",
        "@deepseek-ai/dsh-client-ui-model-selection",
        "@deepseek-ai/dsh-client-ui-settings-models"
      ]
    }
  },
  engines: {
    dsh: ">=0.2.2-rc.5 <=0.4.0-alpha.2"
  },
  devDependencies: {
    "@deepseek-ai/dsh-attachment": "0.2.2-rc.5",
    "@deepseek-ai/dsh-llm": "0.2.2-rc.5",
    "@types/node": "24.10.1",
    "@types/react": "19.2.2",
    esbuild: "0.25.12",
    "playwright-core": "1.65.2",
    typescript: "5.9.3",
    "undici-types": "7.16.0"
  },
  repository: {
    type: "git",
    url: "git+https://github.com/over04/dsh-codex-ws.git"
  },
  dshTest: {
    targets: "web",
    webVersions: [
      "0.2.2-rc.5",
      "0.4.0-alpha.2"
    ]
  },
  homepage: "https://github.com/over04/dsh-codex-ws#readme"
};

// src/host/attribution.ts
function providerHeaders() {
  return attributionHeaders({
    product: package_default.name,
    version: package_default.version,
    url: package_default.homepage,
    suffix: APP_IDENTITY.suffix
  });
}

// src/features/steer.ts
function withPending(body, pending, source) {
  if (body.previous_response_id !== pending.responseId || !source || !body.input.some((item) => item.type === "function_call_output")) return;
  const matches = body.input.filter((item) => item.role === "user" && Array.isArray(item.content) && item.content.length === 1 && item.content[0].type === "input_text" && typeof item.content[0].text === "string" && fingerprint(item.content[0].text) === pending.digest && source.contains(pending.messageId, item.content[0].text));
  if (matches.length !== 1) return;
  return { ...body, input: body.input.filter((item) => item !== matches[0]) };
}
var boundaries = /* @__PURE__ */ new WeakSet();
var isBoundary = (event) => boundaries.has(event);
function followUpBoundary(event) {
  const boundary = { ...event, type: "codex-ws/follow-up" };
  boundaries.add(boundary);
  return boundary;
}
var fallbacks = /* @__PURE__ */ new WeakMap();
var steerFallback = (event) => fallbacks.get(event);
var failedHandoffs = /* @__PURE__ */ new WeakMap();
var failedSteerPredecessor = (event) => failedHandoffs.get(event);
function steeringExchange(source, send) {
  let detach;
  let submitted, accepted, target;
  let waiting, hasCall = false, hasUnsafeCall = false, attempted = false;
  const close = () => {
    detach?.();
    detach = void 0;
  };
  const notice = (kind, { id }) => {
    try {
      source.notice?.({ kind, messageId: id });
    } catch {
    }
  };
  const abandon = () => {
    if (submitted) notice("fallback", submitted);
    submitted = void 0;
    accepted = void 0;
  };
  const queuedFallback = () => {
    if (!waiting || !submitted || !accepted || hasUnsafeCall) return;
    const saved = waiting, response = record(saved.response);
    if (response.id !== target || response.error != null || response.output !== void 0 && !Array.isArray(response.output)) return;
    const terminal = terminalType(saved);
    if (terminal !== "completed" && terminal !== "incomplete") return;
    if (response.status != null && response.status !== terminal) return;
    fallbacks.set(saved, terminal === "completed" ? "completed" : "steered");
    abandon();
    waiting = void 0;
    return saved;
  };
  const state = {
    close,
    abandon,
    queuedFallback,
    pending: void 0,
    retire: false,
    get awaitingSuccessor() {
      return !!waiting;
    },
    get heldUsage() {
      return waiting && eventUsage(waiting);
    },
    // A boundary is not a terminal event for the outer DSH stream. It finishes
    // the old response's blocks and advances usage before indices start at zero.
    handle(event) {
      const response = record(event.response), steer = record(event.steer);
      if (event.type === "response.created") {
        const id = nonempty(response.id);
        const frames = [];
        if (waiting) {
          if (!id || id === target || !submitted || !accepted || response.previous_response_id != null && response.previous_response_id !== target) throw Error("Unexpected steering successor");
          if (submitted.commit() === false) {
            state.retire = true;
            const predecessor = queuedFallback();
            return predecessor ? [predecessor] : [];
          }
          const boundary = { ...waiting, type: "codex-ws/steered" };
          boundaries.add(boundary);
          frames.push(boundary);
          notice("delivered", submitted);
          waiting = void 0;
          accepted = void 0;
          submitted = void 0;
          target = void 0;
          hasCall = hasUnsafeCall = attempted = false;
        }
        if (id && !target) {
          target = id;
          detach = source.listen((input) => {
            if (attempted) return;
            attempted = true;
            const frame = JSON.stringify({ type: "response.steer", previous_response_id: id, input: input.text });
            if (send(frame)) {
              submitted = input;
              notice("sent", input);
            } else notice("fallback", input);
          });
        }
        return [...frames, event];
      }
      if (event.type === "response.steer.accepted") {
        if (submitted && target === steer.previous_response_id && !accepted) accepted = nonempty(steer.id);
        return [];
      }
      if (event.type === "response.steer.failed" || submitted && event.type === "error" && ["steering_not_supported", "too_many_pending_steers", "response_not_found"].includes(String(record(event.error).code))) {
        if (!submitted || steer.previous_response_id && steer.previous_response_id !== target || accepted && steer.id !== accepted) return [];
        close();
        const fallback = queuedFallback();
        if (fallback) return [fallback];
        abandon();
        if (!waiting) return [];
        const saved = waiting;
        waiting = void 0;
        return [saved];
      }
      if (event.type === "response.steer.pending") return [];
      const terminal = terminalType(event);
      if (waiting && (terminal === "completed" || terminal === "incomplete" || !terminal && hasResponseWork(event))) {
        throw Error("Unexpected event before steering successor");
      }
      if (waiting && terminal) failedHandoffs.set(event, waiting);
      const itemKind = record(event.item).type;
      if (itemKind === "function_call" || event.type.startsWith("response.function_call_arguments.")) hasCall = true;
      hasUnsafeCall ||= hasCall || itemKind === "custom_tool_call" || event.type.startsWith("response.custom_tool_call_input.") || Array.isArray(response.output) && response.output.some((item) => ["function_call", "custom_tool_call"].includes(String(record(item).type)));
      if (terminal) {
        close();
        if (submitted && target && accepted) {
          if (response.id && response.id !== target) throw Error("Unexpected steering target");
          if (terminal === "completed" && (hasCall || Array.isArray(response.output) && response.output.some((item) => record(item).type === "function_call"))) {
            state.pending = { responseId: target, steerId: accepted, messageId: submitted.id, digest: fingerprint(submitted.text) };
            abandon();
          } else if (terminal === "completed" || terminal === "incomplete" && record(response.incomplete_details).reason === "steered") {
            waiting = event;
            return [];
          } else abandon();
        } else if (submitted) {
          state.retire = true;
          abandon();
        }
      }
      return [event];
    }
  };
  return state;
}

// src/features/handshake.ts
import { channel } from "node:diagnostics_channel";
var created = channel("undici:request:create");
var received = channel("undici:request:headers");
var failed = channel("undici:request:error");
var opened = channel("undici:websocket:open");
var sizeHeader = "x-codex-websocket-max-message-bytes";
var allowed = /* @__PURE__ */ new Set(["retry-after", "x-error-json", "x-request-id", "request-id"]);
function handshake() {
  let request;
  let socket;
  const facts = {};
  function size(value) {
    const raw = String(value);
    if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) facts.maxMessageBytes = Number(raw);
  }
  function upgraded(message) {
    const data = record(message);
    if (socket && socket === data.websocket) size(record(record(data.handshakeResponse).headers)[sizeHeader]);
  }
  function bind(message) {
    const candidate = record(message).request;
    if (!request && candidate && typeof candidate === "object" && record(candidate).upgrade === "websocket") request = candidate;
  }
  function headers(message) {
    const data = record(message);
    if (!request || request !== data.request) return;
    const response = record(data.response);
    if (typeof response.statusCode !== "number") return;
    if (response.statusCode !== 101) facts.status = response.statusCode;
    const pairs = response.headers;
    if (!Array.isArray(pairs)) return;
    const picked = {};
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const name2 = String(pairs[i]).toLowerCase();
      if (response.statusCode === 101 && name2 === sizeHeader) size(pairs[i + 1]);
      if (allowed.has(name2)) picked[name2] = String(pairs[i + 1]).slice(0, 256);
    }
    facts.headers = picked;
  }
  function failure(message) {
    const data = record(message);
    if (request && request === data.request) facts.networkCode = networkCode(data.error);
  }
  return {
    facts,
    open(construct) {
      created.subscribe(bind);
      received.subscribe(headers);
      failed.subscribe(failure);
      opened.subscribe(upgraded);
      try {
        const result = construct();
        socket = result;
        return result;
      } finally {
        created.unsubscribe(bind);
      }
    },
    dispose() {
      received.unsubscribe(headers);
      failed.unsubscribe(failure);
      opened.unsubscribe(upgraded);
      socket = request = void 0;
    }
  };
}
function networkCode(error) {
  for (let i = 0; i < 4 && error; i++) {
    const { code, cause } = record(error);
    if (typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)) return code;
    error = cause;
  }
}

// node_modules/@deepseek-ai/dsh-brand/lib/index.js
function brandString(value) {
  return value;
}

// node_modules/@deepseek-ai/dsh-llm/lib/types/brand.js
function ToolCallId(id) {
  return brandString(id);
}
function ProviderRequestId(id) {
  return brandString(id);
}

// src/features/failure.ts
var spendLimits = /* @__PURE__ */ new Set(["api_key_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_spend_limit_exceeded"]);
var runtimeDenials = /* @__PURE__ */ new Set(["runtime_assertion_invalid", "runtime_instance_paused", "runtime_instance_revoked", "invalid_agent_instance_assertion"]);
var workspaceDenials = /* @__PURE__ */ new Set(["invalid_workspace_selected", "codex_workspace_access_denied", "daybreak_red_strong_session_required", "access_program_not_enabled"]);
var invalidInputs = /* @__PURE__ */ new Set([
  "invalid_prompt",
  "invalid_access_program",
  "unsupported_access_program",
  "audio_too_large",
  "audio_too_short",
  "invalid_audio",
  "invalid_audio_data",
  "invalid_audio_format",
  "missing_audio_sample_rate"
]);
var refusals = /* @__PURE__ */ new Set(["cyber_policy", "bio_policy", "misalignment_policy_violation", "content_policy_violation"]);
function identityCode(headers) {
  const value = normalizedHeaders(headers)["x-error-json"];
  if (typeof value !== "string" || !/^[a-zA-Z0-9+/]+={0,2}$/.test(value) || value.length % 4) return;
  try {
    const body = record(JSON.parse(Buffer.from(value, "base64").toString("utf8")));
    return nonempty(record(body.error).code);
  } catch {
    return;
  }
}
function terminalProviderCode(status, code, type, headers = {}, detailCode) {
  if (status === 401 || status === 403) {
    const identity3 = identityCode(headers);
    if (runtimeDenials.has(code ?? "") || runtimeDenials.has(identity3 ?? "")) return "AUTH";
    if (status === 403 && workspaceDenials.has(detailCode ?? code ?? identity3 ?? "")) return "AUTH";
  }
  if (status === 429 && (type === "usage_limit_reached" || type === "usage_not_included" || type === "insufficient_quota" || code === "organization_usage_limit_exceeded")) return "QUOTA";
  if (!code) return;
  if (status === void 0 || status === 429) {
    if (spendLimits.has(code) || code === "credit_balance_exhausted" || code === "insufficient_quota") return "QUOTA";
    if (code === "flex_unavailable") return "PROVIDER_ERROR";
  }
  if ((status === void 0 || status === 403) && code === "inference_hook_denied") return "AUTH";
  if ((status === void 0 || status === 400 || status === 403 || status === 404) && code === "model_not_found") return "INVALID_REQUEST";
  if (status === 403 && code === "misalignment_policy_violation") return "CONTENT_REFUSED";
  if (status === void 0 || status === 400) {
    if (code === "context_length_exceeded") return "CONTEXT_WINDOW_EXCEEDED";
    if (code === "budget_reached") return "QUOTA";
    if (invalidInputs.has(code)) return "INVALID_REQUEST";
    if (refusals.has(code)) return "CONTENT_REFUSED";
  }
  if (status === void 0) {
    if (code === "usage_not_included") return "QUOTA";
    if (code === "daybreak_red_strong_session_required" || code === "access_program_not_enabled") return "AUTH";
  }
}
function classifyFailure(message, code, status) {
  const text2 = [code, message].filter((value) => typeof value === "string" || typeof value === "number").join(" ");
  if (status === 401 || status === 403 || /invalid[_ ]api[_ ]key|unauthorized|forbidden/i.test(text2)) return "AUTH";
  if (code === "slow_down" || code === "rate_limit_exceeded") return "RATE_LIMIT";
  if (code === "server_is_overloaded" || code === "policy_capacity_unavailable") return "SERVER";
  if (/insufficient[_ ]quota|quota[_ ]exceeded|balance|usage_limit_reached/i.test(text2)) return "QUOTA";
  if (/context.*(length|window|exceed)|maximum context/i.test(text2)) return "CONTEXT_WINDOW_EXCEEDED";
  if (/content_filter|content_policy_violation/i.test(text2)) return "CONTENT_REFUSED";
  if (status === 429 || /rate.?limit/i.test(text2)) return "RATE_LIMIT";
  if (status === 408 || /timed?\s?out|timeout/i.test(text2)) return "TIMEOUT";
  if (status && status >= 500) return "SERVER";
  if (status && status >= 400) return "INVALID_REQUEST";
  if (/\b(?:401|403)\b/.test(text2)) return "AUTH";
  if (/\b429\b/.test(text2)) return "RATE_LIMIT";
  if (/\b5\d\d\b|internal server|server_error|server_is_overloaded|bad gateway|service unavailable|upstream/i.test(text2)) return "SERVER";
  if (/\b(?:400|413)\b|invalid.?request/i.test(text2)) return "INVALID_REQUEST";
  if (/websocket|connection|socket|network|fetch|terminated|premature/i.test(text2)) return "TRANSPORT";
  return "PROVIDER_ERROR";
}
function safeMessage(value, secret) {
  const text2 = nonempty(value) ?? "provider failure";
  const masked = secret ? text2.replaceAll(secret, "[redacted]") : text2;
  return masked.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 500);
}
function normalizedHeaders(value) {
  const headers = /* @__PURE__ */ Object.create(null);
  for (const [name2, raw] of Object.entries(record(value))) {
    if ((typeof raw === "number" || typeof raw === "string") && /^[\t\x20-\x7e]*$/.test(String(raw))) {
      headers[name2.toLowerCase()] = String(raw);
    }
  }
  return headers;
}
function retryDelay(headers, receivedAt) {
  const value = nonempty(normalizedHeaders(headers)["retry-after"])?.trim();
  if (!value) return;
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1e3;
    if (!Number.isSafeInteger(ms)) return;
    return Math.max(0, ms - (receivedAt === void 0 ? 0 : Math.floor(performance.now() - receivedAt)));
  }
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value) && !/^[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT$/.test(value) && !/^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(value)) return;
  const when = Date.parse(value.endsWith(" GMT") ? value : value + " GMT");
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
}
function rateLimitDelay(code, message) {
  if (code !== "rate_limit_exceeded" && code !== "slow_down") return;
  const match = /try again in\s*(\d+(?:\.\d+)?)\s*(seconds?|ms|s)/i.exec(message);
  if (!match) return;
  const delay = match[2].toLowerCase() === "ms" ? Math.floor(Number(match[1])) : Math.ceil(Number(match[1]) * 1e3);
  if (Number.isSafeInteger(delay)) return delay;
}
function providerFailure(event, secret) {
  const error = eventError(event);
  const inner = normalizedHeaders(error.headers);
  const outer = normalizedHeaders(event.headers);
  const headers = { ...outer, ...inner };
  const status = failureStatus(event);
  const code = error.code ?? event.code ?? error.type;
  const message = nonempty(error.message) ?? nonempty(event.message) ?? nonempty(code) ?? "response failed";
  const requestId = nonempty(headers["x-request-id"] ?? headers["x-oai-request-id"] ?? headers["x-openai-request-id"] ?? headers["x-ms-request-id"] ?? headers["request-id"] ?? event.request_id ?? error.request_id);
  const failed2 = event.type === "response.failed";
  const delay = retryDelay(inner) ?? (failed2 ? rateLimitDelay(error.code, message) : retryDelay(outer));
  const terminal = terminalProviderCode(
    failed2 ? void 0 : status,
    nonempty(error.code ?? event.code),
    nonempty(error.type),
    outer,
    nonempty(record(event.detail).code)
  );
  return {
    code: terminal ?? classifyFailure(message, code, status),
    message: safeMessage(message, secret),
    ...status ? { status } : {},
    ...delay !== void 0 ? { providerRetryAfterMs: delay } : {},
    ...requestId && requestId.length <= 256 && (!secret || !requestId.includes(secret)) ? { requestId: ProviderRequestId(requestId) } : {}
  };
}
var normalRetries = /* @__PURE__ */ new Set(["INVALID_TOOL_ARGUMENTS", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"]);
function guardReplay(chunk, workStarted) {
  if (!workStarted || chunk.type !== "finish" || chunk.reason.kind !== "error") return chunk;
  const { failure } = chunk.reason;
  if (!normalRetries.has(failure.code)) return chunk;
  return { ...chunk, reason: { kind: "error", failure: {
    ...failure,
    code: "CODEX_REPLAY_BLOCKED",
    message: `已收到输出或用量信号，停止自动重试以免重复计费。${failure.code}: ${failure.message}`
  } } };
}
function abortedFinish(message = "request aborted by caller") {
  return { type: "finish", reason: { kind: "aborted", failure: { message, code: "ABORTED" } } };
}
function errorFinish(error, { aborted = false, secret = "" } = {}) {
  if (aborted) return abortedFinish();
  const fields = record(error);
  const message = safeMessage(error instanceof Error ? error.message : error, secret);
  const failure = {
    ...providerFailure({
      type: "error",
      error: { code: fields.code, type: fields.errorType, message },
      headers: fields.headers,
      status: fields.status
    }, secret),
    ...typeof fields.retryAt === "number" ? { providerRetryAfterMs: Math.max(0, Math.ceil(fields.retryAt - performance.now())) } : {}
  };
  if (fields.exhausted === true && failure.code !== "AUTH") {
    return { type: "finish", reason: { kind: "error", failure: { ...failure, code: "CODEX_RETRY_EXHAUSTED" } } };
  }
  const localCode = nonempty(fields.code);
  if (localCode && [
    "STREAM_CLOSED",
    "MALFORMED_RESPONSE",
    "INVALID_REQUEST",
    "UNSUPPORTED_OPTION",
    "UNSUPPORTED_REASONING_EFFORT",
    "REASONING_DEADLINE_EXCEEDED"
  ].includes(localCode)) {
    return { type: "finish", reason: { kind: "error", failure: { message, code: localCode } } };
  }
  return { type: "finish", reason: { kind: "error", failure } };
}
var count = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : void 0;
function mergeUsage(previous, update) {
  if (!isRecord(update)) return previous;
  if (!isRecord(previous)) return update;
  const input = count(update.input_tokens ?? update.prompt_tokens);
  const output = count(update.output_tokens ?? update.completion_tokens);
  return {
    input_tokens: input ?? previous.input_tokens ?? previous.prompt_tokens,
    output_tokens: output ?? previous.output_tokens ?? previous.completion_tokens,
    total_tokens: count(update.total_tokens) ?? (input == null && output == null ? previous.total_tokens : void 0),
    input_tokens_details: {
      ...record(previous.input_tokens_details ?? previous.prompt_tokens_details),
      ...record(update.input_tokens_details ?? update.prompt_tokens_details)
    },
    output_tokens_details: {
      ...record(previous.output_tokens_details ?? previous.completion_tokens_details),
      ...record(update.output_tokens_details ?? update.completion_tokens_details)
    }
  };
}
function usageOf(usage) {
  if (!isRecord(usage)) return;
  const input = count(usage.input_tokens ?? usage.prompt_tokens);
  const output = count(usage.output_tokens ?? usage.completion_tokens);
  const total = count(usage.total_tokens);
  if (input === void 0 && output === void 0 && total === void 0) return;
  const details = record(usage.input_tokens_details ?? usage.prompt_tokens_details);
  const cached = count(details.cached_tokens);
  const written = count(details.cache_write_tokens) ?? 0;
  const cacheTotal = (cached ?? 0) + written;
  const validCache = input !== void 0 && cacheTotal <= input;
  const reasoning = count(record(usage.output_tokens_details ?? usage.completion_tokens_details).reasoning_tokens);
  const sum = input !== void 0 && output !== void 0 ? count(input + output) : void 0;
  const exact = total === void 0 ? sum : total >= (input ?? 0) + (output ?? 0) && (sum === void 0 || total === sum) ? total : void 0;
  return {
    inputTokens: (input ?? 0) - (validCache ? cacheTotal : 0),
    outputTokens: output ?? 0,
    ...exact !== void 0 ? { totalTokens: exact } : {},
    ...validCache && cached !== void 0 ? { cacheReadTokens: cached } : {},
    ...validCache && written ? { cacheWriteTokens: written } : {},
    ...reasoning && reasoning <= (output ?? 0) ? { reasoningTokens: reasoning } : {}
  };
}

// src/features/recovery.ts
var TransportError = class extends Error {
  phase;
  code;
  status;
  errorType;
  detailCode;
  retryAt;
  param;
  headers;
  workStarted = false;
  usage;
  exhausted = false;
  retryAtHost = false;
  constructor(message, { phase = "stream", code } = {}) {
    super(message);
    this.name = "TransportError";
    this.phase = phase;
    this.code = code;
  }
};
function checkAbort(signal) {
  if (signal?.aborted) throw new TransportError("Request was aborted", { code: "ABORTED" });
}
function captureAdvice(error, delay) {
  if (delay !== void 0) error.retryAt = performance.now() + delay;
}
function remainingAdvice(error) {
  if (error.retryAt === void 0) return retryDelay(error.headers ?? {});
  return Math.max(0, Math.ceil(error.retryAt - performance.now()));
}
function eventFailure(error, event) {
  const failure = providerFailure(event);
  error.headers = failure.requestId ? { "x-request-id": failure.requestId } : void 0;
  captureAdvice(error, failure.providerRetryAfterMs);
  return error;
}
function resetError(event, expired) {
  const error = new TransportError(expired ? "WebSocket connection expired" : "Previous response not found", { code: "WS_RESET" });
  return eventFailure(error, event);
}
function httpResponseError(status, headers, envelope, text2 = "", receivedAt) {
  const detail = record(envelope.error);
  const blocked = status === 403 && text2.includes("Cloudflare") && text2.includes("blocked");
  const message = nonempty(detail.message) ?? nonempty(record(envelope.detail).message) ?? nonempty(envelope.message);
  const error = new TransportError(message ?? (blocked ? "Access blocked by Cloudflare" : `HTTP ${status}`), {
    phase: "request",
    code: nonempty(detail.code) ?? status
  });
  error.status = status;
  error.errorType = nonempty(detail.type);
  error.detailCode = nonempty(record(envelope.detail).code);
  error.param = nonempty(detail.param);
  error.headers = Object.fromEntries(Object.entries(headers).filter(([name2]) => /^(?:x-(?:(?:oai-|openai-|ms-)?request-id|error-json)|request-id|retry-after)$/i.test(name2)));
  captureAdvice(error, retryDelay(headers, receivedAt));
  error.workStarted = hasResponseWork({ ...envelope, type: "error" });
  error.usage = eventUsage(envelope);
  return error;
}
function retryPolicy(error) {
  const { status, code } = error;
  if (status === 400 || terminalProviderCode(status, nonempty(code), error.errorType, error.headers, error.detailCode)) return "never";
  if (status === 429) return "limit";
  if (status === void 0 || status === 503) {
    if (code === "server_is_overloaded") return "overloaded";
    if (code === "policy_capacity_unavailable") return "capacity";
  }
  return "backoff";
}
function transientEvent(event) {
  if (hasResponseWork(event)) return;
  if (event.type === "response.incomplete") {
    if (record(record(event.response).incomplete_details).reason === "content_filter") {
      return new TransportError("Response incomplete: content_filter", { code: "content_filter" });
    }
    return;
  }
  if (event.type !== "response.failed" && event.type !== "error") return;
  const detail = eventError(event);
  const code = nonempty(detail.code) ?? nonempty(event.code);
  const status = event.type === "error" ? failureStatus(event) : void 0;
  if (code === "previous_response_not_found" || code === "previous_response_id_not_found" || code === "websocket_connection_limit_reached") return;
  if (event.type === "error" && !status && code !== "server_is_overloaded" && code !== "policy_capacity_unavailable" && code !== "websocket_message_too_large") return;
  const error = new TransportError(nonempty(detail.message) ?? nonempty(event.message) ?? code ?? "response failed", { code });
  error.status = status;
  error.errorType = nonempty(detail.type);
  error.detailCode = nonempty(record(event.detail).code);
  error.headers = record(event.headers);
  if (retryPolicy(error) === "never" && code !== "websocket_message_too_large") return;
  return eventFailure(error, event);
}
var connectionCodes = /* @__PURE__ */ new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ENETDOWN",
  "ECONNREFUSED",
  "EADDRNOTAVAIL",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT"
]);
function httpFailure(reason, receivedHeaders, timedOut) {
  const connecting = !receivedHeaders && !timedOut && !!reason && connectionCodes.has(reason);
  const message = timedOut ? "SSE idle timeout" : `SSE connection failed: ${reason ?? "connection lost"}`;
  return new TransportError(message, {
    phase: receivedHeaders ? "stream" : connecting ? "connect" : "request",
    code: connecting ? reason : "STREAM_CLOSED"
  });
}
function backoff(retries) {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(200 * 2 ** retries * (0.9 + Math.random() * 0.2)));
}
function requestRetryDelay(error, retries, limit) {
  if (!(error instanceof TransportError) || retries >= limit || error.phase === "stream" || error.workStarted || error.code === "ABORTED" || error.status !== void 0 && error.status < 500) return;
  return remainingAdvice(error) ?? backoff(retries);
}
var RetryBudget = class {
  retries = 0;
  networkDelay = 5e3;
  limit;
  canFallback;
  fallback;
  constructor(limit, transport) {
    this.limit = limit;
    this.fallback = transport === "sse";
    this.canFallback = transport === "auto";
  }
  get http() {
    return this.fallback;
  }
  switchToHttp() {
    if (this.fallback) return;
    this.fallback = true;
    this.retries = 0;
  }
  decide(error, warmup2, waitForNetwork = false, notify) {
    const { status, code } = error;
    if (error.workStarted || error.exhausted || code === "ABORTED" || !warmup2 && code === "MALFORMED_RESPONSE") throw error;
    const advice = remainingAdvice(error);
    const switchNow = !this.http && (error.phase === "connect" && status === 426 || code === "websocket_message_too_large" || code === "WS_UNAVAILABLE");
    if (switchNow && !this.canFallback) throw error;
    if (warmup2 && !switchNow) return advice ?? 0;
    const policy = retryPolicy(error);
    if (policy === "never" && !switchNow) throw error;
    if (policy !== "backoff" && advice === void 0 && !switchNow) {
      error.exhausted = true;
      throw error;
    }
    if (this.http && waitForNetwork && error.phase === "connect" && status === void 0) {
      const delay = this.networkDelay;
      this.networkDelay = Math.min(6e4, delay * 2);
      notify?.({ kind: "network" });
      return delay;
    }
    if (!switchNow && this.retries < this.limit) {
      const delay = advice ?? backoff(this.retries);
      this.retries++;
      const longWait = advice !== void 0 && advice >= 1e4 && (policy === "limit" || policy === "overloaded");
      if (this.http || this.retries > 1 || longWait) {
        notify?.({ kind: "retry", attempt: this.retries, limit: this.limit });
      }
      return delay;
    }
    if (!this.http && this.canFallback) {
      this.switchToHttp();
      notify?.({ kind: "fallback" });
      return advice ?? 0;
    }
    error.exhausted = true;
    throw error;
  }
};
async function waitForRetry(ms, signal) {
  checkAbort(signal);
  while (ms > 0) {
    const interval = Math.min(ms, 2147483647);
    await new Promise((resolve) => {
      const timer = setTimeout(finish, interval);
      function finish() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      }
      signal?.addEventListener("abort", finish, { once: true });
    });
    checkAbort(signal);
    ms -= interval;
  }
}

// src/features/routing.ts
import { createHash as createHash4, randomUUID } from "node:crypto";
var turnStateHeader = "x-codex-turn-state";
function promptCacheKey(sessionId, purpose, provider) {
  if (!sessionId) return;
  const identity3 = JSON.stringify(["dsh-codex-ws/v1", provider, sessionId, purpose]);
  return "cws_" + createHash4("sha256").update(identity3).digest("base64url");
}
function turnKey(messages) {
  for (let i = messages.length - 1; i >= 0; --i) {
    const message = messages[i];
    if (message.role !== "user") continue;
    if (!("source" in message)) return;
    if (message.source?.kind === "user") return message.id;
  }
}
function routeFor(session, key, body, window) {
  const previousWindow = session.window ?? 0;
  if (window !== void 0) {
    session.window = window;
    session.checkpoint = void 0;
  } else {
    const checkpoint = [...body.input].reverse().find((item) => item.type === "compaction")?.encrypted_content;
    if (typeof checkpoint === "string") {
      const digest2 = createHash4("sha256").update(checkpoint).digest("hex");
      if (session.checkpoint !== digest2) {
        session.checkpoint = digest2;
        session.window = (session.window ?? 0) + 1;
      }
    }
  }
  if (!session.contextWindowId || (session.window ?? 0) !== previousWindow) {
    session.contextWindowId = randomUUID();
  }
  if (key && session.turn?.key === key) return session.turn;
  const turn = { id: randomUUID(), key };
  session.turn = key ? turn : void 0;
  return turn;
}
function rememberRoute(turn, value) {
  if (turn && !turn.state && typeof value === "string" && /^[\x20-\x7e]{1,8192}$/.test(value)) turn.state = value;
}
function captureMetadata(turn, headers) {
  for (const [name2, value] of Object.entries(record(headers))) {
    if (name2.toLowerCase() === turnStateHeader) rememberRoute(turn, value);
  }
}
function turnMetadata(body, turn, thread, window, phase, contextWindowId) {
  const warm = body.generate === false;
  const ids = { session_id: thread, thread_id: thread, turn_id: turn.id, ...warm ? {} : { root_turn_id: turn.id } };
  const windowId = thread + ":" + window;
  const compact = phase ?? (body.input.at(-1)?.type === "compaction_trigger" ? "mid_turn" : void 0);
  const manual = compact === "standalone_turn";
  const json = JSON.stringify({
    ...ids,
    window_id: windowId,
    window_number: window,
    ...contextWindowId ? { context_window_id: contextWindowId } : {},
    model: body.model,
    request_kind: warm ? "prewarm" : compact ? "compaction" : "turn",
    ...compact ? { compaction: {
      trigger: manual ? "manual" : "auto",
      reason: manual ? "user_requested" : compact === "model_downshift" ? "model_downshift" : "context_limit",
      implementation: "responses_compaction_v2",
      phase: compact === "model_downshift" ? "pre_turn" : compact,
      strategy: "memento"
    } } : {}
  });
  const headers = { "x-codex-window-id": windowId };
  if (json.length <= 8096 && /^[\x20-\x7e]+$/.test(json)) headers["x-codex-turn-metadata"] = json;
  return { ids, headers };
}
function wsPayload(body, turn, thread, window, phase, contextWindowId, responsesLite = false) {
  const metadata = { ...record(body.client_metadata) };
  if (thread) {
    const { ids, headers } = turnMetadata(body, turn, thread, window, phase, contextWindowId);
    Object.assign(metadata, ids, headers);
  }
  if (turn.state) metadata[turnStateHeader] = turn.state;
  if (responsesLite) metadata[WS_RESPONSES_LITE_METADATA_KEY] = "true";
  metadata["x-codex-ws-stream-request-start-ms"] = String(Date.now());
  return { ...body, stream: true, client_metadata: metadata };
}

// src/features/transport.ts
var messageOf = (error) => error instanceof Error ? error.message : String(error);
var OPENAI_BETA_WEBSOCKETS = "responses_websockets=2026-02-06";
var IDLE_POOL_SIZE = 2;
var GLOBAL_IDLE_LIMIT = 32;
var IDLE_SOCKET_TTL_MS = 3 * 60 * 1e3;
var MAX_PENDING_EVENTS = 4096;
var MAX_PENDING_BYTES = 32 * 1024 * 1024;
function closeSocket(socket, reason = "done") {
  try {
    socket.close(1e3, reason);
  } catch {
  }
}
function reusable(entry) {
  return entry.socket.readyState === 1;
}
function threadOf(request) {
  return promptCacheKey(request.sessionId, request.purpose, request.provider);
}
function requestHeaders(settings, request, http = false) {
  const { body, turn, window } = request;
  const session = threadOf(request);
  const requestId = session ?? request.requestId;
  const model = nonempty(body.model);
  const tier = nonempty(body.service_tier);
  const hint = model && (tier ? `model=${model};tier=${tier}` : `model=${model}`);
  return {
    authorization: `Bearer ${settings.apiKey}`,
    ...providerHeaders(),
    originator: "dsh-codex-ws",
    "x-codex-beta-features": "remote_compaction_v2",
    "x-codex-exclude": "tools",
    "x-codex-exclude-stream-fields": "delta.sequence_number,reasoning.added.encrypted_content",
    ...hint && hint.length <= 8096 && /^[\x20-\x7e]+$/.test(hint) ? { "x-codex-routing-hint": hint } : {},
    ...http && request.responsesLite ? { [RESPONSES_LITE_HEADER]: "true" } : {},
    ...session ? { "session-id": session, "thread-id": session } : {},
    ...requestId ? { "x-client-request-id": requestId } : {},
    ...session && turn ? turnMetadata(body, turn, session, window ?? 0, request.compactionPhase, request.contextWindowId).headers : {}
  };
}
var newPool = () => ({ owners: /* @__PURE__ */ new Map(), idle: /* @__PURE__ */ new Set(), generations: /* @__PURE__ */ new Map(), sessions: /* @__PURE__ */ new Map() });
var defaultPool = newPool();
function sessionTransport(pool, key, probe, provider, sessionId, purpose) {
  let state = pool.sessions.get(key) ?? { sessionId, provider, purpose, http: false, initialized: false };
  if (probe && state.http && state.retryWsAt !== void 0 && Date.now() >= state.retryWsAt) {
    state = { ...state, turn: state.turn && { ...state.turn }, http: false, retryWsAt: void 0 };
  }
  if (sessionId) {
    pool.sessions.delete(key);
    pool.sessions.set(key, state);
    if (pool.sessions.size > 1024) {
      for (const [oldest, policy] of pool.sessions) {
        if (policy.sessionId && pool.owners.has(policy.sessionId) && policy.purpose === void 0) continue;
        policy.startup?.controller.abort();
        pool.sessions.delete(oldest);
        for (const lease of pool.idle) if (lease.key === oldest) remove(lease, true);
        break;
      }
    }
  }
  return state;
}
var HANDOFF_MS = 15e3;
var handoffKey = Symbol.for("dsh-codex-ws/idle-handoff/v1");
var registry = globalThis;
var handoffs = registry[handoffKey] ??= /* @__PURE__ */ new WeakMap();
function mountSocketPool(root) {
  const previous = root && handoffs.get(root);
  const pool = newPool();
  if (root && previous) {
    handoffs.delete(root);
    clearTimeout(previous.timer);
    if (previous.pool.sessions && Date.now() < previous.deadline) {
      for (const [id, owner] of previous.pool.owners ?? []) pool.owners.set(id, owner);
      for (const [key, state] of previous.pool.sessions) {
        if (state.sessionId) {
          const keepTurn = !state.purpose && pool.owners.get(state.sessionId)?.deref();
          pool.sessions.set(key, { ...state, turn: keepTurn ? state.turn : void 0 });
        }
      }
    }
    for (const entry of [...previous.pool.idle]) {
      remove(entry);
      if (Date.now() >= entry.idleUntil || Date.now() >= previous.deadline || !reusable(entry)) {
        remove(entry, true);
        continue;
      }
      entry.pool = pool;
      entry.policy = pool.sessions.get(entry.key);
      if (!entry.policy) {
        remove(entry, true);
        continue;
      }
      entry.generation = generation(pool, entry.provider);
      release(entry, true, entry.idleUntil);
    }
  }
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    pool.generations.clear();
    for (const state of pool.sessions.values()) {
      state.startup?.controller.abort();
      state.startup = void 0;
    }
    for (const entry of pool.idle) {
      if (!root || !entry.conversation || !reusable(entry)) remove(entry, true);
    }
    if (!root) {
      pool.sessions.clear();
      pool.owners.clear();
      return;
    }
    if (!pool.idle.size && !pool.sessions.size) return;
    const owner = root;
    handoffs.get(owner)?.expire();
    const expire = () => {
      clearTimeout(timer);
      if (handoffs.get(owner)?.pool === pool) handoffs.delete(owner);
      closeIdleSockets(void 0, pool);
    };
    const timer = setTimeout(expire, HANDOFF_MS);
    timer.unref?.();
    handoffs.set(owner, { pool, deadline: Date.now() + HANDOFF_MS, timer, expire });
  }
  return { pool, dispose };
}
function generation(pool, provider) {
  const epoch = pool.generations.get(provider) ?? Symbol();
  pool.generations.set(provider, epoch);
  return epoch;
}
function remove(entry, close = false) {
  entry.pool.idle.delete(entry);
  clearTimeout(entry.timer);
  entry.timer = void 0;
  if (entry.retire) {
    for (const type of ["error", "close", "message"]) entry.socket.removeEventListener(type, entry.retire);
    entry.retire = void 0;
  }
  if (close) {
    entry.continuation = null;
    closeSocket(entry.socket);
  }
}
function idleNotice(data, pending) {
  try {
    const text2 = decodeText(data);
    if (text2.length > MAX_PENDING_BYTES) return false;
    const event = parseEvent(text2);
    if (pending && event.type === "response.steer.pending") {
      const steer = record(event.steer);
      return steer.id === pending.steerId && steer.previous_response_id === pending.responseId;
    }
    return isRateLimit(event.type) && !hasResponseWork(event) && event.response == null && event.response_id == null && event.stream_id == null;
  } catch {
    return false;
  }
}
function release(entry, keep, idleUntil) {
  const { idle, generations } = entry.pool;
  if (!keep || entry.generation !== generations.get(entry.provider) || !reusable(entry) || entry.policy !== entry.pool.sessions.get(entry.key) || entry.policy?.http) {
    remove(entry, true);
    return;
  }
  idle.add(entry);
  entry.retire = (event) => {
    if (event.type === "message" && "data" in event && idleNotice(event.data, entry.pendingSteer)) return;
    remove(entry, true);
  };
  for (const type of ["error", "close", "message"]) entry.socket.addEventListener(type, entry.retire);
  entry.idleUntil = entry.conversation ? Infinity : idleUntil ?? Date.now() + IDLE_SOCKET_TTL_MS;
  if (!entry.conversation) {
    entry.timer = setTimeout(() => remove(entry, true), Math.max(0, entry.idleUntil - Date.now()));
    entry.timer.unref?.();
  }
  const peers = [...idle].filter((other) => other.key === entry.key);
  for (const extra of peers.slice(0, -IDLE_POOL_SIZE)) remove(extra, true);
  for (const extra of [...idle].filter((other) => !other.conversation).slice(0, -GLOBAL_IDLE_LIMIT)) remove(extra, true);
}
async function acquire(settings, request, fresh) {
  checkAbort(request.signal);
  const { body, sessionId, provider, purpose } = request;
  const pool = settings.socketPool ?? defaultPool;
  const affinity = nonempty(body.prompt_cache_key);
  const key = poolKey(settings, sessionId, provider, purpose, affinity);
  if (!fresh) {
    const available = [];
    for (const entry2 of [...pool.idle].reverse()) {
      if (!reusable(entry2) || Date.now() >= entry2.idleUntil) {
        remove(entry2, true);
        continue;
      }
      if (entry2.key !== key) continue;
      if (!!entry2.responsesLite !== !!request.responsesLite) {
        remove(entry2, true);
        continue;
      }
      if (entry2.pendingSteer) {
        const delta = entry2.window === request.window && !request.compactionPhase && (!request.precedingResponseId || request.precedingResponseId === entry2.pendingSteer.responseId) ? withPending(continuationBody(body, entry2.continuation, sessionId), entry2.pendingSteer, request.steering) : void 0;
        remove(entry2, !delta);
        entry2.pendingSteer = void 0;
        if (delta) return { entry: entry2, body: delta, path: "ws-delta" };
        continue;
      }
      available.push(entry2);
      const state = entry2.continuation;
      if (entry2.window !== request.window) continue;
      if (!request.compactionTail && request.precedingResponseId && request.precedingResponseId !== state?.responseId) continue;
      const tail = request.compactionTail;
      let candidate = body;
      if (tail) {
        const trigger = body.input.at(-1);
        const length = body.input.length - 1 - (tail.bound ? tail.items.length : 0);
        if (trigger?.type !== "compaction_trigger" || !state || state.responseId !== tail.responseId || state.inputLength !== length || state.prefix.length !== length + tail.items.length) continue;
        if (!tail.bound) candidate = { ...body, input: [...body.input.slice(0, -1), ...tail.items, trigger] };
      }
      const incremental = continuationBody(candidate, state, sessionId);
      if (incremental.previous_response_id) {
        remove(entry2);
        return { entry: entry2, body: incremental, replay: candidate, path: "ws-delta" };
      }
    }
    if (available.length) {
      const match = available.length > 1 ? available.find((e) => matchesCompactPrefix(body, e.continuation)) : void 0;
      const entry2 = match ?? available[0];
      remove(entry2);
      return { entry: entry2, body, path: "ws-reused" };
    }
  }
  const epoch = generation(pool, provider);
  const policy = pool.sessions.get(key);
  const { socket, maxMessageBytes } = await connect(settings, request);
  const entry = {
    key,
    socket,
    maxMessageBytes,
    policy,
    provider,
    responsesLite: request.responsesLite,
    generation: epoch,
    continuation: null,
    pool,
    idleUntil: 0,
    conversation: !!provider && !!sessionId && !!affinity && !purpose
  };
  return { entry, body, path: fresh ? "ws-retry" : request.compactionTail?.bound ? "ws-restored" : "ws-new" };
}
function connect(settings, request) {
  const { signal } = request;
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    let socket, timer, settled = false;
    const trace = handshake();
    const cleanup = () => {
      trace.dispose();
      clearTimeout(timer);
      socket?.removeEventListener("open", onOpen);
      socket?.removeEventListener("error", onError);
      socket?.removeEventListener("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (socket) closeSocket(socket);
      reject(error);
    };
    const onOpen = () => queueMicrotask(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ socket, maxMessageBytes: trace.facts.maxMessageBytes });
    });
    const rejected = (event) => {
      const { status, headers, networkCode: cause } = trace.facts;
      const code = cause ?? networkCode(record(event).error);
      const detail = status ? `HTTP ${status}` : code ?? nonempty(record(event).message) ?? "handshake closed without a response";
      const error = new TransportError(`WebSocket connect failed: ${detail}`, { phase: "connect", code });
      error.status = status;
      error.headers = headers;
      fail(error);
    };
    const onError = rejected, onClose = rejected;
    const onAbort = () => fail(new TransportError("Request was aborted", { code: "ABORTED" }));
    try {
      if (typeof WebSocket !== "function") throw new Error("WebSocket unavailable");
      socket = trace.open(() => new WebSocket(settings.wsUrl, {
        headers: { ...requestHeaders(settings, request), "openai-beta": OPENAI_BETA_WEBSOCKETS }
      }));
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", onOpen);
      socket.addEventListener("error", onError);
      socket.addEventListener("close", onClose);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      timer = setTimeout(() => fail(new TransportError("WebSocket connect timeout", { phase: "connect" })), settings.connectTimeoutMs);
    } catch (error) {
      fail(new TransportError(`WebSocket connect failed: ${messageOf(error)}`, { phase: "connect", code: networkCode(error) ?? "WS_UNAVAILABLE" }));
    }
  });
}
function decodeText(data) {
  if (typeof data !== "string") throw new Error("unsupported WebSocket message type");
  return data;
}
async function* exchange(entry, settings, body, fresh, signal, source) {
  const socket = entry.socket;
  const steering = source && steeringExchange(source, (frame) => {
    if (signal?.aborted || socket.readyState !== 1 || terminalReceived || failure || Buffer.byteLength(frame) > (entry.maxMessageBytes ?? MAX_PENDING_BYTES)) return false;
    try {
      socket.send(frame);
      return true;
    } catch {
      return false;
    }
  });
  const queue = [];
  let pending = 0;
  let failure, wake, timer;
  let terminalReceived = false;
  let receivedFrame = false;
  let responseId;
  const notify = () => {
    const fn = wake;
    wake = null;
    fn?.();
  };
  const fail = (message, code = "STREAM_CLOSED") => {
    if (failure || terminalReceived) return;
    failure = new TransportError(message, { code });
    if (steering?.awaitingSuccessor) {
      failure.workStarted = true;
      failure.usage = steering.heldUsage;
    }
    clearTimeout(timer);
    closeSocket(socket);
    notify();
  };
  function enqueue(frame, bytes) {
    const id = nonempty(record(frame.response).id) ?? nonempty(frame.response_id);
    if (id && responseId && id !== responseId) {
      fail("Responses id changed during streaming", "MALFORMED_RESPONSE");
      return false;
    }
    if (pending + bytes > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_EVENTS) {
      fail("WebSocket response queue limit exceeded", "MALFORMED_RESPONSE");
      return false;
    }
    responseId = isBoundary(frame) ? void 0 : responseId ?? id;
    terminalReceived = terminalType(frame) !== void 0;
    pending += bytes;
    queue.push({ event: frame, bytes });
    return true;
  }
  const connectionLost = (message, code) => {
    if (failure || terminalReceived || signal?.aborted) return;
    const predecessor = steering?.queuedFallback();
    if (!predecessor) {
      fail(message, code);
      return;
    }
    if (!enqueue(predecessor, Buffer.byteLength(JSON.stringify(predecessor)))) return;
    clearTimeout(timer);
    closeSocket(socket);
    notify();
  };
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => connectionLost("WebSocket idle timeout"), settings.streamIdleTimeoutMs);
  };
  const onMessage = (event) => {
    if (failure || steering?.retire) return;
    if (terminalReceived) {
      if (!idleNotice(event.data, entry.pendingSteer)) closeSocket(socket);
      return;
    }
    try {
      if (typeof event.data !== "string") {
        connectionLost("Unexpected binary WebSocket message");
        return;
      }
      const text2 = event.data;
      receivedFrame = true;
      const bytes = Buffer.byteLength(text2);
      if (pending + bytes > MAX_PENDING_BYTES || queue.length >= MAX_PENDING_EVENTS) {
        fail("WebSocket response queue limit exceeded", "MALFORMED_RESPONSE");
        return;
      }
      let data;
      try {
        data = parseEvent(text2);
      } catch {
        resetTimer();
        return;
      }
      if (data.stream_id != null && data.stream_id !== body.stream_id) {
        fail("Unexpected Responses stream id", "MALFORMED_RESPONSE");
        return;
      }
      const frames = steering?.handle(data) ?? [data];
      if (steering?.pending) entry.pendingSteer = steering.pending;
      for (const frame of frames) {
        const size = frame === data ? bytes : Buffer.byteLength(JSON.stringify(frame));
        if (!enqueue(frame, size)) return;
      }
      if (steering?.retire) {
        if (!terminalReceived) {
          fail("Unverified steering predecessor", "MALFORMED_RESPONSE");
          return;
        }
        closeSocket(socket);
      }
      if (terminalReceived) clearTimeout(timer);
      else resetTimer();
      notify();
    } catch {
      fail("Invalid WebSocket JSON event", "MALFORMED_RESPONSE");
    }
  };
  const onError = (event) => connectionLost("WebSocket error before response finished: " + (networkCode(record(event).error) ?? "connection lost"));
  const onClose = (event) => {
    const code = record(event).code;
    connectionLost(
      "WebSocket closed before response finished" + (typeof code === "number" ? ` (${code})` : ""),
      code === 1009 && !receivedFrame ? "websocket_message_too_large" : "STREAM_CLOSED"
    );
  };
  const onAbort = () => fail("Request was aborted", "ABORTED");
  socket.addEventListener("message", onMessage);
  socket.addEventListener("error", onError);
  socket.addEventListener("close", onClose);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    checkAbort(signal);
    if (socket.readyState !== 1) throw new TransportError("WebSocket closed before send", { phase: fresh ? "stream" : "connect" });
    const frame = serializeRequest(body, true);
    if (entry.maxMessageBytes !== void 0 && Buffer.byteLength(frame) > entry.maxMessageBytes) {
      throw new TransportError("WebSocket frame exceeds the negotiated size limit", { code: "websocket_message_too_large" });
    }
    resetTimer();
    try {
      socket.send(frame);
    } catch {
      throw new TransportError("WebSocket send failed", { code: "STREAM_CLOSED" });
    }
    while (true) {
      checkAbort(signal);
      const next = queue.shift();
      if (next) {
        pending -= next.bytes;
        yield next.event;
        if (terminalType(next.event)) return;
      } else {
        if (failure) throw failure;
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    steering?.close();
    steering?.abandon();
    clearTimeout(timer);
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("error", onError);
    socket.removeEventListener("close", onClose);
    signal?.removeEventListener("abort", onAbort);
  }
}
function warmPrefix(request) {
  const { input } = request.body;
  if (request.purpose || !request.sessionId || !nonempty(request.body.prompt_cache_key)) return 0;
  const length = input.findIndex((item) => item.role !== "developer" && item.role !== "system");
  return length > 0 && input.slice(length).every((item) => item.role === "user") ? length : 0;
}
async function prewarmSession(settings, request, idle = () => true) {
  const { sessionId, provider, body } = request;
  const affinity = nonempty(body.prompt_cache_key);
  if (!settings.prewarm || settings.transport !== "auto" || settings.configurationError || settings.persistent || !sessionId || !provider || !affinity || request.purpose || request.compactionPhase || request.window || request.signal?.aborted || body.previous_response_id || !body.input.length || !body.input.every((item) => item.role === "developer" || item.role === "system") || !idle()) return;
  const pool = settings.socketPool ?? defaultPool;
  const key = poolKey(settings, sessionId, provider, void 0, affinity);
  const session = sessionTransport(pool, key, false, provider, sessionId);
  const nextConfig = configFingerprint(body);
  if (session.used || session.http) return;
  if (session.initialized && session.prewarmConfig === nextConfig) return;
  if (session.startup) {
    session.startup.controller.abort();
    await session.startup.done;
    if (session.used || session.http || !idle()) return;
  }
  for (const lease of pool.idle) if (lease.key === key) remove(lease, true);
  session.initialized = true;
  session.prewarmConfig = nextConfig;
  const controller = new AbortController();
  const idleLimit = settings.streamIdleTimeoutMs > 0 ? settings.streamIdleTimeoutMs : 3e5;
  const warmupTimeoutMs = Math.min(idleLimit, Math.max(settings.connectTimeoutMs * 4, 6e4));
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(warmupTimeoutMs),
    ...request.signal ? [request.signal] : []
  ]);
  const turn = { id: randomUUID2() };
  const contextWindowId = session.contextWindowId ??= randomUUID2();
  const warm = { ...request, signal, turn, contextWindowId, body: { ...body, generate: false } };
  const prepare = async () => {
    const { entry } = await acquire(settings, warm, false);
    let keep = false;
    try {
      if (signal.aborted || pool.sessions.get(key) !== session) return;
      entry.window = 0;
      if (session.startup?.claimed || !idle()) {
        keep = true;
        return;
      }
      const id = await warmup(entry, settings, warm);
      if (!id || signal.aborted) return;
      entry.continuation = {
        sessionId,
        responseId: id,
        fingerprint: nextConfig,
        inputLength: body.input.length,
        prefix: body.input.map(fingerprint)
      };
      entry.warmState = turn.state;
      keep = true;
    } finally {
      if (!keep && !session.used && !session.http && session.prewarmConfig === nextConfig) session.prewarmConfig = void 0;
      release(entry, keep && !signal.aborted);
    }
  };
  const done = prepare().catch((error) => {
    if (error instanceof TransportError && error.phase === "connect" && error.status === 426) session.http = true;
  }).finally(() => {
    session.startup = void 0;
  });
  session.startup = { done, controller, claimed: false, startedAt: Date.now() };
  await done;
}
async function warmup(entry, settings, request) {
  let id;
  let output = false;
  const payload = wsPayload(request.body, request.turn, threadOf(request), 0, void 0, request.contextWindowId, request.responsesLite);
  for await (const event of exchange(entry, settings, payload, false, request.signal)) {
    if (isResponseMetadata(event.type)) captureMetadata(request.turn, event.headers);
    const terminal = terminalType(event);
    if (terminal === "completed") {
      const response = record(event.response);
      if (!output && (response.output === void 0 || Array.isArray(response.output) && !response.output.length)) id = nonempty(response.id);
    } else if (terminal) {
      if (!output && !hasResponseWork(event) && terminal === "failed" && request.responsesLite && liteRejected(request.body, eventError(event).message ?? event.message, failureStatus(event), eventError(event).param)) {
        settings.rememberStandardResponses?.();
      }
      throw transientEvent(event) ?? new TransportError("WebSocket warmup rejected");
    } else if (hasResponseWork(event)) output = true;
  }
  return id;
}
async function* wsAttempt(settings, request, fresh, auto) {
  const { entry, body, replay, path } = await acquire(settings, request, fresh);
  if (body.previous_response_id) rememberRoute(request.turn, entry.warmState);
  entry.warmState = void 0;
  if (replay) request.body = replay;
  const full = request.body;
  if (!request.turnKey && entry.turn && body.previous_response_id && body.input[0]?.type === "function_call_output") {
    request.turn = entry.turn;
  }
  entry.turn = void 0;
  entry.continuation = null;
  entry.window = request.window;
  let keep = false, workStarted = false, started = false;
  const announced = [];
  let implicitOrder;
  const finished = [];
  const finishedIds = /* @__PURE__ */ new Set();
  let observed = 0;
  let consistent = true;
  let continued = false;
  try {
    const frame = body;
    request.onTransport?.("websocket", frame.previous_response_id ? "ws-delta" : path);
    const routed = auto || !!request.turnKey || !!request.compactionPhase;
    const payload = routed ? wsPayload(frame, request.turn, request.thread, request.window, request.compactionPhase, request.contextWindowId, request.responsesLite) : request.responsesLite ? { ...frame, client_metadata: { ...record(frame.client_metadata), [WS_RESPONSES_LITE_METADATA_KEY]: "true" } } : frame;
    for await (const event of exchange(entry, settings, payload, fresh, request.signal, request.steering)) {
      continued ||= isBoundary(event);
      if (routed && isResponseMetadata(event.type)) captureMetadata(request.turn, event.headers);
      const terminal = terminalType(event);
      if (request.onReady && !terminal) notifyReady(request, entry.key, event);
      workStarted ||= hasResponseWork(event) || !!failedSteerPredecessor(event);
      if (!workStarted && terminal === "failed") {
        const status = failureStatus(event);
        const expired = !started && event.type === "error" && (!status || status === 400) && eventError(event).code === "websocket_connection_limit_reached";
        if ((auto || !fresh) && (expired || frame.previous_response_id && missingPreviousResponse(event))) {
          throw resetError(event, expired);
        }
      }
      started ||= isLifecycle(event.type);
      if (typeof event.output_index === "number") {
        implicitOrder ??= false;
        if (implicitOrder) consistent = false;
        observed = Math.max(observed, event.output_index + 1);
      }
      if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
        const added = event.type === "response.output_item.added";
        const item = record(event.item);
        const implicit = event.output_index === void 0;
        implicitOrder ??= implicit;
        const i = implicit ? added ? announced.length : finished.length : event.output_index;
        const id = nonempty(item.id);
        if (implicit !== implicitOrder || typeof i !== "number" || !Number.isSafeInteger(i) || i < 0) consistent = false;
        else if (added) {
          if (i !== announced.length) consistent = false;
          else announced.push({ id, type: item.type });
        } else {
          const prior = announced[i];
          const key = id ?? prior?.id;
          const call = item.type === "function_call" && nonempty(item.call_id);
          const identity3 = key ? `id:${key}` : call ? `call:${call}` : `slot:${i}`;
          if (finishedIds.has(identity3) || finished[i] || (announced.length ? !prior : i !== finished.length) || prior && (prior.type !== item.type || id && prior.id && id !== prior.id)) consistent = false;
          else {
            finished[i] = item;
            finishedIds.add(identity3);
          }
        }
        if (implicit) observed = Math.max(observed, announced.length, finished.length);
      }
      yield event;
      if (!terminal || steerFallback(event)) continue;
      const interrupted2 = terminal === "incomplete" && record(record(event.response).incomplete_details).reason === "interrupted";
      const response = completedSegment(event, finished.filter(Boolean));
      if (response) {
        checkAbort(request.signal);
        if (!continued && consistent && (interrupted2 || !observed || observed === finishedIds.size)) {
          entry.continuation = commitContinuation(full, response, request.sessionId);
        }
        if (entry.continuation && Array.isArray(response.output) && response.output.some((item) => record(item).type === "function_call")) {
          entry.turn = request.turn;
        }
        keep = true;
      }
    }
  } finally {
    release(entry, keep && !request.signal?.aborted);
  }
}
function closeSession(pool, sessionId) {
  pool.owners.delete(sessionId);
  for (const [key, state] of pool.sessions) {
    if (state.sessionId === sessionId) {
      state.startup?.controller.abort();
      pool.sessions.delete(key);
    }
  }
  for (const entry of pool.idle) if (entry.policy?.sessionId === sessionId) remove(entry, true);
}
function closeIdleSockets(provider, pool = defaultPool) {
  const { idle, generations } = pool;
  if (provider === void 0) generations.clear();
  else generations.delete(provider);
  for (const [key, state] of pool.sessions) {
    if (provider === void 0 || state.provider === provider) {
      state.startup?.controller.abort();
      pool.sessions.delete(key);
    }
  }
  for (const entry of [...idle]) {
    if (provider === void 0 || entry.provider === provider) remove(entry, true);
  }
}
async function* sseEvents(settings, request) {
  for (let retries = 0; ; retries++) {
    try {
      yield* sseAttempt(settings, request);
      return;
    } catch (error) {
      checkAbort(request.signal);
      const limit = settings.requestMaxRetries ?? 4;
      const delay = requestRetryDelay(error, retries, limit);
      if (delay === void 0) throw error;
      if (delay >= 1e4) request.onRecovery?.({ kind: "retry", attempt: retries + 1, limit });
      await waitForRetry(delay, request.signal);
    }
  }
}
async function drainFinalChunk(reader) {
  let remaining = Buffer.byteLength("data: [DONE]\r\n\r\n");
  const timer = setTimeout(() => {
    void reader.cancel().catch(() => {
    });
  }, 100);
  timer.unref?.();
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!value.length || value.length > remaining) break;
      remaining -= value.length;
    }
    await reader.cancel();
  } catch {
  } finally {
    clearTimeout(timer);
  }
}
async function* sseAttempt(settings, request) {
  const { signal } = request;
  checkAbort(signal);
  const body = { ...request.body };
  for (const key of ["type", "previous_response_id", "background", "stream_id", "generate"]) delete body[key];
  if (request.turn) {
    const thread = threadOf(request);
    if (thread) {
      const meta = turnMetadata(body, request.turn, thread, request.window ?? 0, request.compactionPhase, request.contextWindowId);
      body.client_metadata = { ...record(body.client_metadata), ...meta.ids, ...meta.headers };
    }
  }
  const headers = {
    ...requestHeaders(settings, request, true),
    ...request.turn?.state ? { [turnStateHeader]: request.turn.state } : {},
    accept: "text/event-stream",
    "content-type": "application/json"
  };
  const controller = new AbortController();
  let timer;
  let reader;
  let timedOut = false;
  let receivedHeaders = false;
  const cancel = () => {
    controller.abort();
    void reader?.cancel().catch(() => {
    });
  };
  const arm = () => {
    clearTimeout(timer);
    if (settings.streamIdleTimeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        cancel();
      }, settings.streamIdleTimeoutMs);
    }
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    arm();
    request.onTransport?.("sse", "sse");
    const response = await fetch(settings.sseUrl, {
      method: "POST",
      redirect: "error",
      headers,
      body: serializeRequest(body, false),
      signal: controller.signal
    });
    receivedHeaders = true;
    if (response.ok) rememberRoute(request.turn, response.headers.get(turnStateHeader));
    if (!response.ok) {
      const receivedAt = performance.now();
      const text2 = await response.text().catch(() => "");
      let envelope = {};
      try {
        envelope = record(JSON.parse(text2));
      } catch {
      }
      throw httpResponseError(response.status, Object.fromEntries(response.headers), envelope, text2, receivedAt);
    }
    if (!response.body) throw new TransportError("SSE response has no body", { code: "STREAM_CLOSED" });
    const incoming = response.body.getReader();
    reader = incoming;
    const decoder = new TextDecoder();
    const chunked = response.headers.get("transfer-encoding")?.toLowerCase() === "chunked";
    let buffer = "";
    let skipLF = false;
    let responseId;
    arm();
    while (true) {
      checkAbort(signal);
      const result = await incoming.read();
      checkAbort(signal);
      if (timedOut) throw new TransportError("SSE idle timeout");
      let chunk = result.done ? decoder.decode() : decoder.decode(result.value, { stream: true });
      if (skipLF && chunk.startsWith("\n")) chunk = chunk.slice(1);
      if (chunk) skipLF = chunk.endsWith("\r");
      buffer += chunk.replace(/\r\n?/g, "\n");
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n").trim();
        if (!data) continue;
        arm();
        let event;
        try {
          event = parseEvent(data);
        } catch {
          continue;
        }
        const id = nonempty(record(event.response).id) ?? nonempty(event.response_id);
        if (id && responseId && id !== responseId) throw new TransportError("Responses id changed during streaming", { code: "MALFORMED_RESPONSE" });
        responseId ??= id;
        checkAbort(signal);
        clearTimeout(timer);
        const terminal = terminalType(event);
        if (chunked && (terminal === "completed" || terminal === "incomplete")) {
          void drainFinalChunk(incoming);
          reader = void 0;
        }
        yield event;
        if (terminal) return;
        arm();
      }
      if (buffer.length > MAX_PENDING_BYTES) throw new TransportError("SSE frame limit exceeded", { code: "STREAM_CLOSED" });
      if (result.done) return;
    }
  } catch (error) {
    checkAbort(signal);
    if (!timedOut && error instanceof TransportError) throw error;
    throw httpFailure(networkCode(error), receivedHeaders, timedOut);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    if (reader || !receivedHeaders) cancel();
  }
}
function notifyReady(request, key, event) {
  if (!isLifecycle(event.type) && !hasResponseWork(event)) return;
  const { turn, window, contextWindowId } = request;
  request.onReady?.({ key, turn, window, contextWindowId });
  request.onReady = void 0;
}
async function* runTransport(settings, transport, request) {
  try {
    yield* recoverStream(settings, transport, request);
  } finally {
    request.onRecovery?.(null);
  }
}
async function* recoverStream(settings, transport, request) {
  const { provider, sessionId, purpose, signal } = request;
  checkAbort(signal);
  const body = structuredClone(request.body);
  for (const key2 of ["type", "stream", "background", "previous_response_id", "generate"]) delete body[key2];
  const pool = settings.socketPool ?? defaultPool;
  const key = poolKey(settings, sessionId, provider, purpose, nonempty(body.prompt_cache_key));
  const auto = transport === "auto";
  const session = sessionTransport(pool, key, auto && !purpose && !request.budget?.http, provider, sessionId, purpose);
  const startup = session.startup;
  if (startup) {
    startup.claimed = true;
    const abort = () => startup.controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const remaining = Math.max(0, settings.connectTimeoutMs - (Date.now() - startup.startedAt));
    const waitTimer = setTimeout(abort, remaining);
    waitTimer.unref?.();
    try {
      await startup.done;
    } finally {
      clearTimeout(waitTimer);
      signal?.removeEventListener("abort", abort);
    }
    checkAbort(signal);
  }
  const budget = request.budget ?? new RetryBudget(settings.streamMaxRetries ?? 5, auto && session.http ? "sse" : transport);
  const waitForNetwork = settings.unboundedConnectionRetries !== false && !purpose && !!sessionId && !request.bounded;
  const turn = routeFor(session, request.turnKey, body, request.window);
  const prefix = auto && !session.initialized && !budget.http && !settings.persistent ? warmPrefix(request) : 0;
  const attempt = { ...request, body, turn, thread: threadOf(request), window: session.window ?? 0, contextWindowId: session.contextWindowId };
  session.initialized = true;
  session.used = true;
  let fresh = false;
  for (; ; ) {
    checkAbort(signal);
    if (auto && session.http) budget.switchToHttp();
    const http = budget.http;
    const events = http ? sseEvents(settings, attempt) : wsAttempt(settings, attempt, fresh, auto);
    let work = false, ended = false;
    try {
      for await (const event of events) {
        const terminal = terminalType(event);
        if (http && attempt.onReady && !terminal) notifyReady(attempt, key, event);
        if (!work) {
          work = hasResponseWork(event) || !!failedSteerPredecessor(event);
          if (work || terminal) attempt.onRecovery?.(null);
        }
        if (!work && terminal === "failed" && settings.persistent && clockRejected(body, eventError(event).message ?? event.message, failureStatus(event))) {
          throw new ClockRejected();
        }
        if (!work && terminal === "failed" && request.responsesLite && liteRejected(body, eventError(event).message ?? event.message, failureStatus(event), eventError(event).param)) {
          throw new LiteRejected();
        }
        if (!work && (terminal === "failed" || terminal === "incomplete")) {
          const error = transientEvent(event);
          if (error) throw error;
        }
        ended ||= !!terminal;
        yield event;
      }
      if (!ended) throw new TransportError("Stream closed without a terminal response event", { code: "STREAM_CLOSED" });
      return;
    } catch (error) {
      checkAbort(signal);
      if (!(error instanceof TransportError) || error.workStarted || ended) throw error;
      if (work && error.code !== "STREAM_CLOSED") throw error;
      if (settings.persistent && error.phase === "request" && clockRejected(body, error.message, error.status)) {
        throw new ClockRejected();
      }
      if (request.responsesLite && error.phase === "request" && liteRejected(body, error.message, error.status, error.param)) {
        throw new LiteRejected();
      }
      const preconnect = !fresh && prefix > 0 && error.phase === "connect" && (error.status ?? 0) >= 500;
      let fallback = false;
      const delay = budget.decide(error, preconnect, waitForNetwork, (notice) => {
        if (notice?.kind === "fallback") fallback = true;
        else attempt.onRecovery?.(notice);
      });
      if (!http && budget.http) {
        const permanent = error.phase === "connect" && error.status === 426;
        const active = pool.sessions.get(key);
        if (active && (permanent || active === session && !active.http)) {
          active.http = true;
          active.retryWsAt = permanent ? void 0 : Date.now() + Math.max(3e5, delay);
          for (const lease of pool.idle) if (lease.key === key) remove(lease, true);
        }
      }
      const handoff = work && !attempt.resetPartial?.();
      await waitForRetry(delay, signal);
      if (fallback) attempt.onRecovery?.({ kind: "fallback" });
      if (handoff) {
        error.retryAtHost = true;
        throw error;
      }
      fresh = true;
    }
  }
}

// src/host/lifecycle.ts
function bindClients(ctx, pool, lifetime2, reset, startup) {
  const clients = /* @__PURE__ */ new Map();
  const fresh = /* @__PURE__ */ new Set();
  function release2(id) {
    fresh.delete(id);
    clients.get(id)?.controller.abort();
    clients.delete(id);
    closeSession(pool, id);
    reset(id);
  }
  function bind(agent) {
    const id = agent.session?.id;
    if (!id || clients.get(id)?.agent === agent) return;
    if (clients.has(id) || pool.owners.has(id) && pool.owners.get(id)?.deref() !== agent) release2(id);
    clients.set(id, { agent, controller: new AbortController() });
    pool.owners.set(id, new WeakRef(agent));
  }
  function scheduleStartup(agent, client, signal) {
    if (!startup) return;
    const active = AbortSignal.any([lifetime2, client.controller.signal, ...signal ? [signal] : []]);
    const start = setImmediate(() => {
      active.removeEventListener("abort", cancel);
      if (!active.aborted) {
        void startup(agent, active).catch((error) => {
          if (!active.aborted) ctx.logger?.debug?.("codex-ws: startup prewarm skipped:", error instanceof Error ? error.message : String(error));
        });
      }
    });
    const cancel = () => clearImmediate(start);
    active.addEventListener("abort", cancel, { once: true });
  }
  ctx.on("agent/created", ({ agent, source, signal }) => {
    bind(agent);
    const id = agent.session?.id;
    const client = id ? clients.get(id) : void 0;
    if (!startup || !id || !client || source !== "startup" && source !== "clear") return;
    fresh.add(id);
    scheduleStartup(agent, client, signal);
  });
  ctx.on("session/event", (session, event) => {
    const id = session.id;
    if (!id || !fresh.has(id)) return;
    if (event.type === "request/header" || event.type === "turn/start") {
      fresh.delete(id);
      return;
    }
    if (event.type === "model/selection" && !session.requestHeader?.()) {
      const client = clients.get(id);
      if (client && client.agent.session === session) scheduleStartup(client.agent, client);
    }
  });
  ctx.on("agent/disposed", ({ agent }) => {
    const id = agent.session?.id;
    if (id && clients.get(id)?.agent === agent) release2(id);
  });
  const registry2 = ctx.get?.("agents");
  if (registry2) {
    for (const agent of registry2.list()) bind(agent);
    for (const id of pool.owners.keys()) if (!clients.has(id)) release2(id);
  }
  return (id, abort) => {
    const agents = id ? ctx.get?.("agents") : void 0;
    const agent = id ? agents?.get(id) : void 0;
    if (agent) bind(agent);
    const client = id ? clients.get(id) : void 0;
    const session = client?.agent.session;
    const seq = session && agents?.turnBoundaryOf?.(session).openTurnStartSeq;
    const signals = [lifetime2];
    if (client) signals.push(client.controller.signal);
    if (abort) signals.push(abort);
    return { signal: AbortSignal.any(signals), turnKey: seq == null ? void 0 : `${id}:${seq}` };
  };
}

// src/host/state.ts
import { mkdirSync, readFileSync as readFileSync2, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// src/features/model-info.ts
function declaredEfforts(mapping) {
  if (mapping === false) return [];
  if (!isRecord(mapping)) return;
  return EFFORTS.filter((level) => validId(mapping[level]));
}
function effortChoices(profile) {
  const entries = Array.isArray(profile.models) ? profile.models.map((item) => [record(item).id, item]) : Object.entries(record(profile.modelOverrides));
  const choices = entries.flatMap(([id, item]) => {
    const levels = declaredEfforts(record(item).reasoningEfforts);
    return validId(id) && levels ? [[id, levels]] : [];
  });
  return choices.length ? Object.fromEntries(choices) : void 0;
}
function modelInfo(model, profile) {
  const declared = Array.isArray(profile.models) ? profile.models.find((row2) => record(row2).id === model) : void 0;
  const overrides = record(profile.modelOverrides);
  const row = record(declared ?? (Object.hasOwn(overrides, model) ? overrides[model] : void 0));
  const compat = { ...record(profile.compat), ...record(row.compat) };
  return { compat, effortMapping: row.reasoningEfforts, efforts: declaredEfforts(row.reasoningEfforts) };
}

// src/host/status.ts
var keyOf = (sessionId, provider, model) => JSON.stringify([sessionId, provider, model]);
var writeTiming = (res, timing) => res.write("event: timing\ndata: " + JSON.stringify(timing) + "\n\n");
var writeNotice = (res, notice) => res.write("event: recovery\ndata: " + JSON.stringify(notice) + "\n\n");
function createTransportStatus() {
  const recent = /* @__PURE__ */ new Map();
  const viewers = /* @__PURE__ */ new Map();
  const selected = /* @__PURE__ */ new Map();
  const remote = /* @__PURE__ */ new Set();
  const progress = /* @__PURE__ */ new Map();
  function persistent(sessionId, provider, model) {
    const choice = sessionId ? selected.get(sessionId) : void 0;
    return choice?.provider === provider && choice.model === model;
  }
  function notifyMode(res, sessionId, provider, model) {
    res.write("event: persistent\ndata: " + persistent(sessionId, provider, model) + "\n\n");
  }
  function select(sessionId, provider, model, enabled) {
    if (enabled) selected.set(sessionId, { provider, model });
    else if (persistent(sessionId, provider, model)) selected.delete(sessionId);
    for (const [res, target] of viewers) {
      if (target.modes && target.sessionId === sessionId) notifyMode(res, sessionId, target.provider, target.model);
    }
  }
  function revoke(provider, model) {
    for (const [id, choice] of selected) {
      if (choice.provider === provider && (!model || choice.model === model)) select(id, provider, choice.model, false);
    }
  }
  function compacting(sessionId, provider, id) {
    const key = JSON.stringify([sessionId, provider, id]);
    const publish2 = (active) => {
      if (active) remote.add(key);
      else remote.delete(key);
      for (const [res, target] of progress) {
        if (target.key === key) res.write("data: " + active + "\n\n");
      }
    };
    publish2(true);
    return () => publish2(false);
  }
  function publish(key, transport) {
    for (const [res, target] of viewers) {
      if (target.key === key && !res.writableNeedDrain) res.write("data: " + transport + "\n\n");
    }
  }
  function openStream(res, value) {
    res.setHeader("content-type", "text/event-stream");
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-accel-buffering", "no");
    res.write("data: " + value + "\n\n");
  }
  function watch(req, res, providers) {
    const query = new URLSearchParams(req.url?.split("?")[1]);
    const sessionId = query.get("sessionId");
    const compaction = query.get("compaction");
    const provider = query.get("provider");
    const row = providers.find((candidate) => candidate.enabled && candidate.provider === provider);
    if (sessionId && provider && compaction && row?.remoteCompact) {
      const key2 = JSON.stringify([sessionId, provider, compaction]);
      openStream(res, remote.has(key2));
      progress.set(res, { provider, key: key2 });
      res.once("close", () => progress.delete(res));
      return;
    }
    const model = query.get("model");
    const modes = !!model && query.get("persistent") === "1" && allowsPersistent(row, model);
    const video3 = !!model && query.get("video") === "1" && allowsVideo(row, model);
    const recovery = query.get("recovery") === "1";
    if (!sessionId || !provider || !model || !row || !video3 && !modes && !recovery && row.transport !== "auto") {
      res.statusCode = 204;
      res.end();
      return;
    }
    const key = keyOf(sessionId, provider, model);
    openStream(res, row.transport === "auto" ? recent.get(key)?.transport ?? "websocket" : row.transport);
    const notice = recent.get(key)?.notice;
    if (notice) writeNotice(res, notice);
    const timing = recent.get(key)?.timing;
    if (timing) writeTiming(res, timing);
    if (modes) notifyMode(res, sessionId, provider, model);
    viewers.set(res, { key, provider, model, sessionId, modes, video: video3 });
    res.once("close", () => viewers.delete(res));
  }
  function video2(sessionId, provider, model) {
    const key = keyOf(sessionId, provider, model);
    return (read) => {
      for (const [res, viewer] of viewers) {
        if (viewer.key === key && viewer.video) res.write("event: video\ndata: " + JSON.stringify(read) + "\n\n");
      }
    };
  }
  function observe({ sessionId, provider, model, purpose }) {
    if (!sessionId || purpose) return;
    const key = keyOf(sessionId, provider, model);
    const last = recent.get(key);
    const current = { sessionId, provider, transport: last?.transport ?? "websocket", notice: last?.notice ?? null };
    recent.delete(key);
    recent.set(key, current);
    if (recent.size > 256) recent.delete(recent.keys().next().value ?? "");
    const recovery = (notice) => {
      if (recent.get(key) !== current || current.notice === notice) return;
      current.notice = notice;
      for (const [res, target] of viewers) if (target.key === key) writeNotice(res, notice);
    };
    recovery(null);
    const timing = (value) => {
      if (recent.get(key) !== current) return;
      current.timing = value;
      for (const [res, target] of viewers) if (target.key === key) writeTiming(res, value);
    };
    if (last?.timing) timing(null);
    return Object.assign((transport) => {
      if (recent.get(key) !== current || current.transport === transport) return;
      current.transport = transport;
      publish(key, transport);
    }, { recovery, timing });
  }
  function resetSession(sessionId) {
    for (const [key, value] of recent) {
      if (value.sessionId !== sessionId) continue;
      recent.delete(key);
      for (const [res, target] of viewers) if (target.key === key) {
        writeNotice(res, null);
        if (value.timing) writeTiming(res, null);
      }
      publish(key, "websocket");
    }
  }
  function closeProgress(provider) {
    for (const [res, target] of progress) if (target.provider === provider) res.end();
  }
  function reset(provider, mode) {
    closeProgress(provider);
    for (const [key, value] of recent) {
      if (value.provider === provider) recent.delete(key);
    }
    for (const [res, target] of viewers) {
      if (target.provider === provider) res.end(mode ? "data: " + mode + "\n\n" : void 0);
    }
  }
  return {
    observe,
    reset,
    resetSession,
    watch,
    compacting,
    closeProgress,
    persistent,
    select,
    revoke,
    video: video2,
    dispose() {
      selected.clear();
      for (const res of progress.keys()) res.end();
      progress.clear();
      remote.clear();
      for (const res of viewers.keys()) res.end();
      viewers.clear();
      recent.clear();
    }
  };
}

// src/host/steering-status.ts
function createSteeringStatus() {
  const readings = /* @__PURE__ */ new Map();
  const viewers = /* @__PURE__ */ new Map();
  const write = (res, data) => {
    if (res.writableEnded || res.destroyed) {
      viewers.delete(res);
      return;
    }
    try {
      res.write(data);
    } catch {
      viewers.delete(res);
    }
  };
  const publish = (sessionId, res) => {
    const reading = readings.get(sessionId);
    const data = "data: " + JSON.stringify({ active: reading?.active ?? false, items: [...reading?.items.values() ?? []] }) + "\n\n";
    if (res) write(res, data);
    else for (const [viewer, id] of viewers) if (id === sessionId && !viewer.writableNeedDrain) write(viewer, data);
  };
  const reset = (sessionId) => {
    if (readings.delete(sessionId)) publish(sessionId);
  };
  return {
    watch(req, res) {
      const sessionId = new URLSearchParams(req.url?.split("?")[1]).get("sessionId");
      if (!validId(sessionId)) {
        res.statusCode = 400;
        res.end();
        return;
      }
      res.setHeader("content-type", "text/event-stream");
      res.setHeader("cache-control", "no-store");
      res.setHeader("x-accel-buffering", "no");
      viewers.set(res, sessionId);
      res.once("close", () => viewers.delete(res));
      res.on("drain", () => publish(sessionId, res));
      publish(sessionId, res);
    },
    begin(sessionId, provider, owner, active) {
      const previous = readings.get(sessionId);
      readings.delete(sessionId);
      readings.set(sessionId, { owner, provider, active, items: previous?.items ?? /* @__PURE__ */ new Map() });
      if (readings.size > 256) {
        const oldest = [...readings].find(([id, value]) => id !== sessionId && !value.active)?.[0];
        if (oldest) reset(oldest);
      }
      publish(sessionId);
    },
    ready(sessionId, owner, active) {
      const reading = readings.get(sessionId);
      if (!reading || reading.owner !== owner || reading.active === active) return;
      reading.active = active;
      publish(sessionId);
    },
    item(sessionId, item, owner) {
      const reading = readings.get(sessionId);
      if (!reading || owner && reading.owner !== owner) return;
      const previous = reading.items.get(item.messageId);
      if (previous?.kind === item.kind && previous.requestId === item.requestId) return;
      reading.items.delete(item.messageId);
      reading.items.set(item.messageId, item);
      if (reading.items.size > 64) reading.items.delete(reading.items.keys().next().value ?? "");
      publish(sessionId);
    },
    get(sessionId, messageId) {
      return readings.get(sessionId)?.items.get(messageId);
    },
    reset,
    invalidate(provider) {
      for (const [id, reading] of readings) if (reading.provider === provider) reset(id);
    },
    dispose() {
      for (const res of viewers.keys()) res.end();
      viewers.clear();
      readings.clear();
    }
  };
}

// src/host/state.ts
function savedModel(route, model) {
  const { models } = route.profile;
  return !Array.isArray(models) || models.some((entry) => record(entry).id === model);
}
function editModel(next, route, model, body) {
  if (Object.keys(body).length !== 3) return 400;
  const { settings, resetModel, allowVideo, allowPersistent } = body;
  const patch = isModelSettingsPatch(settings) ? settings : void 0;
  if (!patch && resetModel !== true && typeof allowVideo !== "boolean" && typeof allowPersistent !== "boolean") return 400;
  if (allowPersistent !== false && (!next.enabled || !savedModel(route, model))) return 409;
  if (patch || resetModel) {
    const effort = patch?.effort;
    if (effort && effort !== "default") {
      const { efforts } = modelInfo(model, route.profile);
      if (efforts && !efforts.includes(effort)) return 400;
    }
    const updated = { ...modelSettings(next, model), ...patch };
    const values = Object.fromEntries(Object.entries(updated).filter(([key, value]) => value !== MODEL_DEFAULTS[key]));
    const entries = { ...next.modelSettings, [model]: values };
    if (resetModel || !Object.keys(values).length) delete entries[model];
    if (Object.keys(entries).length) next.modelSettings = entries;
    else delete next.modelSettings;
  }
  if (typeof allowVideo === "boolean" || resetModel) {
    const videos = { ...next.videoModels, [model]: true };
    if (!allowVideo) delete videos[model];
    if (Object.keys(videos).length) next.videoModels = videos;
    else delete next.videoModels;
  }
  if (typeof allowPersistent === "boolean" || resetModel) {
    const allowed2 = new Set(next.persistentModels);
    if (allowPersistent) allowed2.add(model);
    else allowed2.delete(model);
    if (allowed2.size) next.persistentModels = [...allowed2];
    else delete next.persistentModels;
  }
}
function readState(path) {
  try {
    const parsed = JSON.parse(readFileSync2(path, "utf8"));
    return record(parsed);
  } catch {
    return {};
  }
}
function writeState(dir, providers) {
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, "state." + process.pid + ".tmp");
  try {
    writeFileSync(temp, JSON.stringify({ providers: [...providers.values()] }, null, 2) + "\n", { mode: 384 });
    renameSync(temp, join(dir, "state.json"));
  } finally {
    rmSync(temp, { force: true });
  }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4096) reject(new Error("body too large"));
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(payload));
}
function registerStateRoute(ctx, config, eligibleRoutes, socketPool) {
  const dir = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "codex-ws");
  const stored = readState(join(dir, "state.json"));
  const rows = Array.isArray(stored.providers) ? stored.providers.map((value) => ({
    enabled: false,
    remoteCompact: false,
    ...record(value)
  })).filter(isProviderState) : [];
  let saved = /* @__PURE__ */ new Map();
  const changes = /* @__PURE__ */ new Set();
  function onChange(listener) {
    changes.add(listener);
    return () => changes.delete(listener);
  }
  for (const {
    provider,
    enabled,
    transport,
    cacheTtl,
    remoteCompact,
    asyncCompact,
    asyncCompactPercent,
    steering: steering2,
    postTurnCompactPercent,
    persistentModels,
    videoModels,
    modelSettings: modelSettings2
  } of rows) {
    saved.set(provider, {
      provider,
      enabled,
      transport,
      remoteCompact,
      ...asyncCompact ? { asyncCompact } : {},
      ...asyncCompactPercent && asyncCompactPercent !== 65 ? { asyncCompactPercent } : {},
      ...steering2 ? { steering: steering2 } : {},
      ...postTurnCompactPercent ? { postTurnCompactPercent } : {},
      ...cacheTtl && cacheTtl !== "default" ? { cacheTtl } : {},
      ...modelSettings2 ? { modelSettings: modelSettings2 } : {},
      ...videoModels ? { videoModels } : {},
      ...persistentModels?.length ? { persistentModels: [...new Set(persistentModels)] } : {}
    });
  }
  const status = createTransportStatus();
  const steering = createSteeringStatus();
  let legacy = !Array.isArray(stored.providers) && isTransport(stored.transport);
  function routes() {
    const routes2 = eligibleRoutes();
    if (legacy && routes2.length) {
      legacy = false;
      for (const { provider } of routes2) saved.set(provider, {
        provider,
        enabled: false,
        transport: isTransport(stored.transport) ? stored.transport : configuredTransport(config),
        remoteCompact: false
      });
      try {
        writeState(dir, saved);
      } catch {
      }
    }
    return routes2;
  }
  function preferences(provider) {
    return saved.get(provider) ?? { provider, enabled: false, transport: configuredTransport(config), remoteCompact: false };
  }
  function capabilities({ provider, profile }) {
    const row = { ...preferences(provider) };
    const choices = effortChoices(profile);
    if (choices) row.modelEfforts = choices;
    if (profile.cacheRetention === "none") row.cacheDisabled = true;
    return row;
  }
  const publicState = (available) => ({ providers: available.map(capabilities) });
  function persistent(route, sessionId, model) {
    return allowsPersistent(preferences(route.provider), model) && savedModel(route, model) && status.persistent(sessionId, route.provider, model);
  }
  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: "exact",
      path: "/codex-ws/state",
      handler: async (req, res) => {
        const rejection = ctx.connection?.requestRejection?.(req);
        if (rejection !== void 0) {
          res.statusCode = rejection;
          res.end();
          return;
        }
        if (req.method === "GET") {
          if (req.headers?.accept === "text/event-stream" && new URLSearchParams(req.url?.split("?")[1]).get("steering") === "1") {
            steering.watch(req, res);
            return;
          }
          const state = publicState(routes());
          if (req.headers?.accept === "text/event-stream") {
            status.watch(req, res, state.providers);
          } else sendJson(res, 200, state);
          return;
        }
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.setHeader("allow", "GET, POST");
          res.end();
          return;
        }
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
        }
        if (!isRecord(body) || !validId(body.provider)) {
          sendJson(res, 400, { error: "Expected a provider" });
          return;
        }
        const available = routes();
        const { provider, model, sessionId } = body;
        const route = available.find((candidate) => candidate.provider === provider);
        if (!route) {
          sendJson(res, 404, { error: "Responses provider unavailable" });
          return;
        }
        const previous = preferences(provider);
        const next = { ...previous };
        if ("persistent" in body) {
          if (Object.keys(body).length !== 4 || !validId(model) || !validId(sessionId) || typeof body.persistent !== "boolean") {
            sendJson(res, 400, { error: "Expected a model, session and Persistent selection" });
            return;
          }
          if (body.persistent && (!allowsPersistent(previous, model) || !savedModel(route, model))) {
            sendJson(res, 409, { error: "Persistent is not enabled for this model" });
            return;
          }
          status.select(sessionId, provider, model, body.persistent);
          sendJson(res, 200, { persistent: persistent(route, sessionId, model) });
          return;
        }
        if ("model" in body) {
          const error = validId(model) ? editModel(next, route, model, body) : 400;
          if (error) {
            sendJson(res, error, { error: error === 409 ? "Save the model and enable Codex mode first" : "Invalid model settings" });
            return;
          }
        } else if (Object.keys(body).length < 2 || "postTurnCompactPercent" in body && !isPostTurnPercent(body.postTurnCompactPercent) || "asyncCompactPercent" in body && !isAsyncCompactPercent(body.asyncCompactPercent) || "enabled" in body && typeof body.enabled !== "boolean" || "remoteCompact" in body && typeof body.remoteCompact !== "boolean" || "asyncCompact" in body && typeof body.asyncCompact !== "boolean" || "steering" in body && typeof body.steering !== "boolean" || "transport" in body && !isTransport(body.transport) || "cacheTtl" in body && !isCacheTtl(body.cacheTtl) || Object.keys(body).some((key) => ![
          "provider",
          "enabled",
          "transport",
          "cacheTtl",
          "remoteCompact",
          "postTurnCompactPercent",
          "asyncCompact",
          "asyncCompactPercent",
          "steering"
        ].includes(key))) {
          sendJson(res, 400, { error: "Expected a provider and valid Codex preferences" });
          return;
        }
        if (typeof body.enabled === "boolean") next.enabled = body.enabled;
        if (isTransport(body.transport)) next.transport = body.transport;
        if (body.cacheTtl && body.cacheTtl !== "default" && route.profile.cacheRetention === "none") {
          sendJson(res, 409, { error: "Prompt cache is disabled on this provider" });
          return;
        }
        if (body.cacheTtl === "default") delete next.cacheTtl;
        else if (isCacheTtl(body.cacheTtl)) next.cacheTtl = body.cacheTtl;
        if (typeof body.remoteCompact === "boolean") next.remoteCompact = body.remoteCompact;
        if (body.asyncCompact && (!next.enabled || !next.remoteCompact) || body.steering && (!next.enabled || next.transport === "sse")) {
          sendJson(res, 409, { error: "Enable Codex mode and the required transport or remote compaction first" });
          return;
        }
        for (const key of ["asyncCompact", "steering"]) {
          if (body[key] === true) next[key] = true;
          else if (body[key] === false) delete next[key];
        }
        if (body.asyncCompact === false) delete next.asyncCompactPercent;
        if (isAsyncCompactPercent(body.asyncCompactPercent)) {
          if (body.asyncCompactPercent !== 65 && (!next.enabled || !next.remoteCompact || !next.asyncCompact)) {
            sendJson(res, 409, { error: "Enable Codex mode, remote compaction and async compaction first" });
            return;
          }
          if (body.asyncCompactPercent === 65) delete next.asyncCompactPercent;
          else next.asyncCompactPercent = body.asyncCompactPercent;
        }
        if (isPostTurnPercent(body.postTurnCompactPercent)) {
          if (body.postTurnCompactPercent && (!next.enabled || !next.remoteCompact)) {
            sendJson(res, 409, { error: "Enable Codex mode and remote compaction first" });
            return;
          }
          if (body.postTurnCompactPercent) next.postTurnCompactPercent = body.postTurnCompactPercent;
          else delete next.postTurnCompactPercent;
        }
        const updated = new Map(saved).set(provider, next);
        try {
          writeState(dir, updated);
        } catch {
          sendJson(res, 500, { error: "Could not save provider settings" });
          return;
        }
        saved = updated;
        const changedModel = validId(model) ? model : void 0;
        if (!changedModel) steering.invalidate(provider);
        for (const listener of changes) listener(provider, previous, next, changedModel);
        if (!next.enabled) status.revoke(provider);
        else if (changedModel && (body.allowPersistent === false || body.resetModel)) status.revoke(provider, changedModel);
        if (previous.enabled !== next.enabled || previous.transport !== next.transport) {
          status.reset(provider, next.enabled && next.transport !== "auto" ? next.transport : void 0);
          closeIdleSockets(provider, socketPool);
        }
        if (previous.remoteCompact && !next.remoteCompact) status.closeProgress(provider);
        sendJson(res, 200, publicState(available));
      }
    });
    return () => {
      steering.dispose();
      status.dispose();
      unregister();
    };
  }, "codex-ws: /codex-ws/state");
  const resetSession = (sessionId) => {
    steering.reset(sessionId);
    status.resetSession(sessionId);
  };
  return { routes, preferences, persistent, onChange, observe: status.observe, resetSession, compacting: status.compacting, video: status.video, steering };
}

// src/features/timing.ts
var calls = /* @__PURE__ */ new Set([
  "local_shell_call",
  "function_call",
  "custom_tool_call",
  "tool_search_call",
  "web_search_call",
  "image_generation_call",
  "compaction",
  "context_compaction"
]);
var deltas = /* @__PURE__ */ new Set([
  "response.output_text.delta",
  "response.reasoning_text.delta",
  "response.reasoning_summary_text.delta",
  "response.reasoning_summary_text.done"
]);
function startsOutput(event) {
  if (deltas.has(event.type)) return !!nonempty(event.delta ?? event.text);
  if (event.type !== "response.output_item.added" && event.type !== "response.output_item.done") return false;
  const item = record(event.item);
  if (calls.has(String(item.type))) return true;
  if (item.type !== "reasoning" && !(item.type === "message" && item.role === "assistant")) return false;
  return [item.content, item.summary].some((parts) => Array.isArray(parts) && parts.some((part) => nonempty(record(part).text)));
}
function buffering(event) {
  const metadata = event.type === "response.metadata" ? record(event.metadata) : {};
  if (isRecord(event.safety_buffering) || metadata.type === "safety_buffering") return true;
  if (metadata.type === "safety_buffering_released") return false;
}
var ResponseTimer = class {
  start = performance.now();
  first;
  created = 0;
  reports = 0;
  engine;
  observe(event) {
    if (this.first === void 0 && startsOutput(event)) this.first = performance.now() - this.start;
    if (event.type === "response.created") this.created++;
    if (event.type !== "responsesapi.websocket_timing") return;
    const metrics = record(event.timing_metrics), path = record(metrics.critical_path);
    const id = nonempty(metrics.response_id);
    const total = path.engine_iapi_total_ms, generation2 = path.sampling_and_stream_total_ms;
    if (!id || path.scope !== "response" || path.num_engine_calls !== 1 || typeof total !== "number" || !Number.isFinite(total) || typeof generation2 !== "number" || !Number.isFinite(generation2) || generation2 < 0 || generation2 > total) return;
    this.reports++;
    this.engine = { id, generationMs: generation2, engineFirstMs: total - generation2 };
  }
  finish(id, outputTokens) {
    const result = { elapsedMs: performance.now() - this.start };
    if (this.first !== void 0) result.firstMs = this.first;
    if (outputTokens !== void 0) result.outputTokens = outputTokens;
    if (this.engine && this.created === 1 && this.reports === 1 && id === this.engine.id) {
      result.generationMs = this.engine.generationMs;
      result.engineFirstMs = this.engine.engineFirstMs;
    }
    return result;
  }
};

// src/features/responses.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// src/features/checkpoint.ts
function isCompaction(item) {
  return isRecord(item) && item.type === "compaction" && !!nonempty(item.encrypted_content) && (item.status === void 0 || item.status === "completed");
}
function checkpointBlock(route, output, requestPath, windowNumber = 1, coveredAnswer, clock) {
  if (!output.every((item) => isRecord(item) && nonempty(item.type) && item.type !== "compaction_trigger" && (item.type !== "compaction" || isCompaction(item))) || !output.some(isCompaction) || requestPath === "compact" && output.some((item) => Array.isArray(item.content) && item.content.some((part) => part?.type === "codex_image"))) {
    throw Error("Codex 远程压缩未返回有效的加密检查点");
  }
  const text2 = output.flatMap((item) => item.type === "message" && item.role === "user" && Array.isArray(item.content) ? item.content.flatMap((part) => typeof part?.text === "string" ? [part.text] : []) : []);
  return {
    type: "text",
    text: text2.join("\n"),
    codexWs: {
      version: 1,
      provider: route.provider,
      model: route.model,
      endpoint: endpoint(route),
      source: route.source,
      requestPath,
      windowNumber,
      ...coveredAnswer ? { coveredAnswer } : {},
      ...clock ? { clock } : {},
      ...requestPath && requestPath !== "compact" ? { userPrefixOnly: true } : {},
      output
    }
  };
}
function checkpointData(message) {
  if (message.role !== "user" || record(message.source).kind !== "compact-checkpoint") return;
  for (const block of message.content) {
    const data = record(block).codexWs;
    if (isRecord(data)) return data;
  }
}
function replayCheckpoint(message, route, userItems) {
  const data = checkpointData(message);
  if (!data || data.provider !== route.provider || data.endpoint !== endpoint(route) || data.source !== route.source) return;
  if (data.model !== route.model && data.userPrefixOnly !== true) return;
  if (data.version !== 1 || !Array.isArray(data.output) || !data.output.every(isRecord) || !data.output.some(isCompaction) || data.output.some((item) => item.type === "compaction_trigger" || item.type === "compaction" && !isCompaction(item))) {
    throw Error("Codex 远程压缩检查点损坏，已停止发送");
  }
  if (data.userPrefixOnly === true) userItems?.push(...data.output.filter((item) => item.role === "user"));
  const windowNumber = typeof data.windowNumber === "number" && Number.isSafeInteger(data.windowNumber) && data.windowNumber > 0 ? data.windowNumber : 1;
  return {
    output: data.output,
    windowNumber,
    sameModel: data.model === route.model,
    coveredAnswer: data.coveredAnswer,
    clock: readClock(data.clock)
  };
}

// src/features/mapper.ts
function indexOf(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : void 0;
}
function partText(part) {
  const value = part.type === "refusal" ? part.refusal : part.text;
  return typeof value === "string" ? value : void 0;
}
function reasoningText(parts) {
  return Array.isArray(parts) ? parts.map((part) => partText(record(part))).filter(Boolean).join("\n\n") : "";
}
function interrupted(event) {
  return (event.type === "response.incomplete" || isBoundary(event)) && record(record(event.response).incomplete_details).reason === "interrupted";
}
function shouldFollowUp(event) {
  const response = record(event.response);
  if (isBoundary(event) || steerFallback(event) || failedSteerPredecessor(event) || !nonempty(response.id) || event.error != null || response.error != null || failureStatus(event)) return false;
  const resume = interrupted(event);
  if (resume ? response.status != null && response.status !== "incomplete" : event.type !== "response.completed" || terminalType(event) !== "completed" || response.end_turn !== false) return false;
  return response.output === void 0 || Array.isArray(response.output) && response.output.every((item) => isRecord(item) && nonempty(item.type) && (item.type !== "function_call" && item.type !== "custom_tool_call" || resume && item.status === "incomplete"));
}
var ResponseStreamMapper = class {
  ids = /* @__PURE__ */ new Map();
  positions = /* @__PURE__ */ new Map();
  items = /* @__PURE__ */ new Set();
  active;
  pendingTools = /* @__PURE__ */ new Set();
  replay = [];
  timings = /* @__PURE__ */ new Map();
  failure;
  route;
  secret;
  sequentialCutoff;
  completed = false;
  constructor(route, secret, sequentialCutoff = false) {
    this.route = route;
    this.secret = secret;
    this.sequentialCutoff = sequentialCutoff;
  }
  get blockCount() {
    return this.replay.length;
  }
  get hasPendingTool() {
    return this.pendingTools.size > 0;
  }
  shouldFollowUp(event) {
    if (this.completed || this.failure || !shouldFollowUp(event)) return false;
    for (const item of this.items) {
      if (item.kind === "function_call" && (item.done || !interrupted(event))) return false;
    }
    return true;
  }
  invalid(message, code = "MALFORMED_RESPONSE") {
    this.failure ??= { message, code };
  }
  resolve(event, kind, value = {}) {
    const id = nonempty(value.id) ?? nonempty(event.item_id);
    const callId = kind === "function_call" ? nonempty(value.call_id) : void 0;
    const byId = id ? this.ids.get(id) : void 0;
    const position = indexOf(event.output_index) ?? byId?.position;
    const byIndex = position === void 0 ? void 0 : this.positions.get(position);
    const added = event.type === "response.output_item.added";
    const snapshot = event.type === void 0;
    const matches = (candidate) => candidate.kind === kind && (!candidate.callId || !callId || candidate.callId === callId) && (!candidate.id || !id || candidate.id === id) && (candidate.position === void 0 || position === void 0 || candidate.position === position);
    let item = byId ?? byIndex;
    if (!item && !added) {
      if (snapshot) item = [...this.items].find(matches);
      else if (this.active && matches(this.active)) item = this.active;
      else if (id || callId || position !== void 0) {
        const open = [...this.items].filter((candidate) => !candidate.done && matches(candidate));
        if (open.length === 1) item = open[0];
        else if (open.length > 1) {
          this.invalid("Ambiguous Responses output item");
          return;
        }
      } else if (this.items.size && event.type !== "response.output_item.done") return;
    }
    item ??= { kind, parts: /* @__PURE__ */ new Map() };
    if (item.kind !== kind || byId && byIndex && byId !== byIndex || id && item.id && id !== item.id || position !== void 0 && item.position !== void 0 && position !== item.position) {
      this.invalid("Responses output item identity changed during streaming");
      return;
    }
    if (id) {
      item.id = id;
      this.ids.set(id, item);
    }
    if (position !== void 0) {
      item.position = position;
      this.positions.set(position, item);
    }
    this.items.add(item);
    if (!snapshot && !item.done && (added || !this.active)) this.active = item;
    return item;
  }
  open(item, part, chunks) {
    let block = item.parts.get(part);
    if (!block) {
      if (item.kind !== "function_call") for (const call of this.pendingTools) {
        if (call.arguments) this.open(call, 0, chunks);
      }
      else this.pendingTools.delete(item);
      const blockType = item.kind === "message" ? "text" : item.kind === "function_call" ? "tool-call" : "reasoning";
      block = { index: this.replay.length, text: "", closed: false };
      item.parts.set(part, block);
      this.replay.push({ type: blockType });
      chunks.push({ type: "block-start", index: block.index, blockType });
    }
    return block;
  }
  append(item, block, delta, chunks) {
    if (block.closed || typeof delta !== "string" || !delta) return;
    block.text += delta;
    chunks.push({ type: item.kind === "reasoning" ? "reasoning-delta" : "text-delta", index: block.index, text: delta });
  }
  closeText(item, block, chunks, final, emitSuffix = true) {
    if (block.closed) {
      if (item.kind === "message" && final && final !== block.text) this.invalid("Conflicting final text for one Responses part");
      return;
    }
    if (emitSuffix && final && final.startsWith(block.text)) this.append(item, block, final.slice(block.text.length), chunks);
    block.text = final || block.text;
    block.closed = true;
    const type = item.kind === "reasoning" ? "reasoning" : "text";
    chunks.push({ type: "block-end", index: block.index, block: { type, text: block.text } });
  }
  textEvent(event, chunks) {
    const part = record(event.part);
    if (part.type && part.type !== "output_text" && part.type !== "refusal") return;
    const item = this.resolve(event, "message");
    if (!item || item.done) return;
    const block = this.open(item, indexOf(event.content_index) ?? 0, chunks);
    switch (event.type) {
      case "response.content_part.added":
        if (!block.text) this.append(item, block, partText(part), chunks);
        break;
      case "response.output_text.delta":
      case "response.refusal.delta":
        this.append(item, block, event.delta, chunks);
        break;
      default:
        this.closeText(item, block, chunks, partText(part) ?? nonempty(event.refusal) ?? partText(event));
    }
  }
  reasoningEvent(event, chunks) {
    const raw = event.type === "response.reasoning_text.delta";
    const done = event.type === "response.reasoning_summary_text.done";
    const section = indexOf(raw ? event.content_index : event.summary_index);
    if (section === void 0 || !raw && done !== this.sequentialCutoff) return;
    if (done && (!this.active?.id || event.item_id !== this.active.id || this.active.kind !== "reasoning")) return;
    const separator = event.type === "response.reasoning_summary_part.added";
    const text2 = done ? event.text : event.delta;
    if (!separator && (typeof text2 !== "string" || !text2)) return;
    const item = this.resolve(event, "reasoning");
    if (!item || item.done) return;
    if (done) {
      const delivered = item.delivered ??= /* @__PURE__ */ new Set();
      if (delivered.has(section)) return;
      delivered.add(section);
    }
    const channel2 = raw ? 1 : 0;
    if (separator && !item.parts.has(channel2)) return;
    const block = this.open(item, channel2, chunks);
    if (block.text && section !== block.section) this.append(item, block, "\n\n", chunks);
    block.section = section;
    if (!separator) this.append(item, block, text2, chunks);
  }
  toolEvent(item, data, done, snapshot) {
    const id = nonempty(data.call_id);
    const name2 = nonempty(data.name);
    const namespace = nonempty(data.namespace);
    if (id && item.callId && item.callId !== id || name2 && item.name && name2 !== item.name || namespace && item.namespace && namespace !== item.namespace) {
      return this.invalid("Responses function identity changed during streaming");
    }
    if (item.arguments && data.arguments != null && data.arguments !== item.arguments) {
      return this.invalid("Conflicting final function arguments");
    }
    if (done && data.status != null && data.status !== "completed") {
      return this.invalid("Unfinished Responses function call");
    }
    if (snapshot || item.done) return;
    this.pendingTools.add(item);
    item.callId ??= id;
    item.name ??= name2;
    item.namespace ??= namespace;
    if (!done) return;
    if (!id || !name2) return this.invalid("Missing Responses function identity");
    if (typeof data.arguments !== "string" || !validArguments(data.arguments)) {
      return this.invalid("Completed function arguments must be a JSON object", "INVALID_TOOL_ARGUMENTS");
    }
    item.arguments = data.arguments;
  }
  // Keep the DSH block count unchanged. Anchor hosted events to the next real block
  // (or behind the last one), even when the terminal snapshot arrives after text deltas.
  attachTimings() {
    if (!this.timings.size || !this.replay.length) return;
    const ordered = [...this.positions].sort(([a], [b]) => a - b);
    let cursor = 0;
    for (const { position, at, item } of [...this.timings.values()].sort((a, b) => (a.position ?? a.at) - (b.position ?? b.at))) {
      let index = at;
      if (position !== void 0) {
        while (cursor < ordered.length && (ordered[cursor][0] < position || !ordered[cursor][1].parts.size)) cursor++;
        index = cursor === ordered.length ? this.replay.length : Math.min(...Array.from(ordered[cursor][1].parts.values(), (b) => b.index));
      }
      const meta = this.replay[Math.min(index, this.replay.length - 1)];
      const key = index < this.replay.length ? "codexWsBefore" : "codexWsAfter";
      const items = meta[key];
      if (Array.isArray(items)) items.push(item);
      else meta[key] = [item];
    }
  }
  outputItem(event, value, done, chunks) {
    const data = record(value);
    const kind = data.type;
    const snapshot = event.type === void 0;
    if (!done) this.active = void 0;
    if (this.route?.persistent && isTimingItem(data)) {
      if (!done) return;
      const item2 = timingItem(data);
      if (!item2) return this.invalid("Malformed Persistent timing item");
      const position = indexOf(event.output_index);
      const key = nonempty(data.id) ?? position ?? `event-${this.timings.size}`;
      this.timings.set(key, { position, at: this.replay.length, item: item2 });
      return;
    }
    if (kind !== "reasoning" && kind !== "message" && kind !== "function_call") {
      if (kind === "custom_tool_call") this.invalid("Received a custom tool without a DSH function schema");
      return;
    }
    const item = this.resolve(event, kind, data);
    if (!item) return;
    if (kind === "function_call") {
      this.toolEvent(item, data, done, snapshot);
    } else if (kind === "reasoning") {
      const signature = reasoningItem(data);
      if (signature) item.signature = JSON.stringify(signature);
      if (done && !item.done) {
        const summary = reasoningText(data.summary);
        const raw = reasoningText(data.content);
        if (summary || item.parts.has(0)) {
          this.closeText(item, this.open(item, 0, chunks), chunks, summary, !this.sequentialCutoff || snapshot);
        }
        if (item.parts.has(1) || raw && !item.parts.size) this.closeText(item, this.open(item, 1, chunks), chunks, raw);
        if (!item.parts.size) this.closeText(item, this.open(item, 0, chunks), chunks);
      }
    } else {
      if (data.role !== void 0 && data.role !== "assistant") this.invalid("Unexpected Responses output role");
      item.phase = messagePhase(data.phase) ?? item.phase;
      if (item.done) return;
      if (Array.isArray(data.content)) {
        for (const [index, part] of data.content.entries()) {
          if (!isRecord(part) || part.type !== "output_text" && part.type !== "refusal") continue;
          const block = this.open(item, index, chunks);
          if (done) this.closeText(item, block, chunks, partText(part));
          else if (!block.text) this.append(item, block, partText(part), chunks);
        }
      }
      if (done) for (const block of item.parts.values()) this.closeText(item, block, chunks);
    }
    if (done && !snapshot) {
      item.done = true;
      if (this.active === item) this.active = void 0;
    }
  }
  finish(event, terminal, chunks) {
    this.completed = true;
    const response = record(event.response);
    const fallback = steerFallback(event);
    const resume = interrupted(event);
    const boundary = isBoundary(event);
    if ((terminal === "completed" || resume) && (!isRecord(event.response) || event.error != null || response.error != null || failureStatus(event) || resume && response.status != null && response.status !== "incomplete" || response.output !== void 0 && !Array.isArray(response.output))) {
      this.invalid("Invalid Responses completion snapshot");
    }
    if ((terminal === "completed" || terminal === "incomplete") && Array.isArray(response.output)) {
      for (const [output_index, value] of response.output.entries()) {
        const item = record(value);
        if (resume && item.status === "incomplete" && (item.type === "function_call" || item.type === "custom_tool_call")) continue;
        this.outputItem({ output_index }, item, true, chunks);
      }
    }
    const calls2 = [];
    const ids = /* @__PURE__ */ new Set();
    for (const item of this.items) {
      if (item.kind === "function_call") {
        if (resume && !item.done) continue;
        if (fallback || boundary) this.invalid("Unexpected function call in steering predecessor");
        if (terminal !== "completed" && !resume || fallback || boundary || this.failure) continue;
        if (!item.done || !item.arguments || !item.callId || !item.name || ids.has(item.callId)) {
          this.invalid("Missing, duplicate or incomplete Responses function call");
          continue;
        }
        ids.add(item.callId);
        const { index } = this.open(item, 0, chunks);
        if (item.namespace) this.replay[index].codexWsNamespace = item.namespace;
        calls2.push({ type: "block-end", index, block: {
          type: "tool-call",
          id: ToolCallId(item.callId),
          name: item.name,
          arguments: item.arguments
        } });
        continue;
      }
      for (const [part, block] of item.parts) {
        const metadata = this.replay[block.index];
        this.closeText(item, block, chunks);
        if (item.signature && block === item.parts.values().next().value) metadata.thinkingSignature = item.signature;
        if (item.phase) {
          const id = item.id ?? "msg_dsh_" + block.index;
          metadata.textSignature = JSON.stringify({ v: 1, id: part ? id + "_" + part : id, phase: item.phase });
        }
      }
    }
    const reason = record(response.incomplete_details).reason;
    const usage = usageOf(eventUsage(event));
    if (boundary && !this.failure) {
      this.attachTimings();
      this.ids.clear();
      this.positions.clear();
      this.timings.clear();
      this.items.clear();
      this.pendingTools.clear();
      this.active = void 0;
      this.completed = false;
      return;
    }
    if (!this.failure) chunks.push(...calls2);
    if (usage) chunks.push({ type: "usage", usage });
    if (terminal === "cancelled" || resume && !calls2.length && !this.failure) {
      chunks.push(abortedFinish("response cancelled by provider"));
    } else if (terminal === "failed") {
      chunks.push({ type: "finish", reason: { kind: "error", failure: providerFailure(event, this.secret) } });
    } else if (terminal === "incomplete" && reason === "max_output_tokens") {
      chunks.push({ type: "finish", reason: { kind: "max-tokens" } });
    } else if (terminal === "incomplete" && reason === "reasoning_deadline_exceeded") {
      chunks.push({ type: "finish", reason: { kind: "error", failure: {
        code: "REASONING_DEADLINE_EXCEEDED",
        message: "Persistent 推理已到达本轮时限（reasoning_deadline_exceeded）"
      } } });
    } else if (terminal === "incomplete" && !fallback && !resume) {
      const failure = providerFailure({ type: "error", code: reason, message: "response incomplete: " + (nonempty(reason) ?? "unknown") }, this.secret);
      chunks.push({ type: "finish", reason: { kind: "error", failure } });
    } else if (this.failure) {
      chunks.push({ type: "finish", reason: { kind: "error", failure: this.failure } });
    } else {
      const hasCalls = calls2.length > 0;
      this.attachTimings();
      chunks.push({
        type: "finish",
        reason: hasCalls ? { kind: "tool-calls" } : { kind: "stop" },
        ...this.route ? { replayState: replayEnvelope(this.route, this.replay, response.id, hasCalls) } : {}
      });
    }
  }
  handleEvent(event) {
    if (this.completed || !isRecord(event)) return [];
    const chunks = [];
    const terminal = isBoundary(event) ? "completed" : terminalType(event);
    if (terminal) {
      this.finish(event, terminal, chunks);
      return chunks;
    }
    switch (event.type) {
      case "response.output_item.added":
      case "response.output_item.done":
        this.outputItem(event, event.item, event.type === "response.output_item.done", chunks);
        break;
      case "response.content_part.added":
      case "response.content_part.done":
      case "response.output_text.delta":
      case "response.output_text.done":
      case "response.refusal.delta":
      case "response.refusal.done":
        this.textEvent(event, chunks);
        break;
      case "response.reasoning_summary_part.added":
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_summary_text.done":
      case "response.reasoning_text.delta":
        this.reasoningEvent(event, chunks);
        break;
    }
    return chunks;
  }
};

// src/features/responses.ts
function wireEffort(effort, mapping) {
  if (mapping === false || effort === void 0 || effort === null || effort === "") return;
  const mapped = typeof effort === "string" ? record(mapping)[effort] : void 0;
  if (mapped === null) return;
  if (typeof mapped === "string" && mapped) return mapped;
  if (effort === "off") return;
  if (isEffort(effort)) return effort;
  throw Object.assign(new Error("Unknown Responses reasoning effort"), { code: "UNSUPPORTED_REASONING_EFFORT" });
}
function systemText(content) {
  return content.flatMap((part) => part.type === "text" && part.text ? [part.text] : []).join("\n\n");
}
function joinText(content) {
  return content.map((block) => block?.type === "text" && typeof block.text === "string" ? block.text : "").join("");
}
function inputParts(blocks) {
  if (!blocks.some((block) => block?.type === "input_image" || block?.type === "input_video_reference")) {
    const text2 = joinText(blocks);
    return text2 ? [{ type: "input_text", text: text2 }] : [];
  }
  return blocks.flatMap((block) => {
    if (block?.type === "input_image" || block?.type === "input_video_reference") return [block];
    return block?.type === "text" && block.text ? [{ type: "input_text", text: block.text }] : [];
  });
}
function buildCreateBody(settings, options, { transport, profile = {}, userItems }) {
  if (options.stop?.length) {
    throw Object.assign(new Error("Responses does not support stop sequences"), { code: "UNSUPPORTED_OPTION" });
  }
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const persistent = settings.persistent === true && !options.purpose;
  const local = persistent && settings.localClock;
  const thread = promptCacheKey(options.sessionId, options.purpose, options.provider);
  const { compat, effortMapping, efforts } = modelInfo(options.model, profile);
  const developerRole = compat.supportsDeveloperRole === false ? "system" : "developer";
  const lite = usesResponsesLite(settings);
  let previousClock;
  const instructions = [];
  let index = 0;
  for (; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.role !== "system") break;
    const text2 = systemText(message.content);
    if (text2.length > 0) instructions.push(text2);
  }
  if (typeof options.system === "string" && options.system.length > 0) instructions.unshift(options.system);
  const tools = (Array.isArray(options.tools) ? options.tools : []).filter((tool) => tool && typeof tool.name === "string" && tool.name.length > 0 && tool.deferLoading !== true).map((tool) => ({
    type: "function",
    name: tool.name,
    description: typeof tool.description === "string" ? tool.description : "",
    parameters: tool.parameters ?? { type: "object", properties: {} },
    strict: false
  }));
  const addedAt = /* @__PURE__ */ new Map();
  const deferredNames = /* @__PURE__ */ new Set();
  if (lite && tools.length > 0) {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const route = { provider: options.provider, model: options.model, baseURL: settings.baseURL, source: settings.source };
    let windowStart = index;
    if (!options.purpose) {
      for (let i = index; i < messages.length; i++) {
        if (messages[i]?.role === "user" && replayCheckpoint(messages[i], route)) windowStart = i + 1;
      }
    }
    const lastRemoval = /* @__PURE__ */ new Map();
    for (let i = windowStart; i < messages.length; i++) {
      const msg = messages[i];
      if (msg?.role !== "developer" || !Array.isArray(msg.content)) continue;
      for (const block of msg.content) {
        const entry = record(block);
        if (entry.type === "tool-removal" && typeof entry.toolName === "string") lastRemoval.set(entry.toolName, i);
      }
    }
    for (let i = windowStart; i < messages.length; i++) {
      const msg = messages[i];
      if (msg?.role !== "developer" || !Array.isArray(msg.content)) continue;
      const batch = [];
      for (const block of msg.content) {
        const entry = record(block);
        if (entry.type !== "tool-addition" || typeof entry.toolName !== "string") continue;
        const tool = byName.get(entry.toolName);
        if (!tool || i <= (lastRemoval.get(entry.toolName) ?? -1) || deferredNames.has(entry.toolName)) continue;
        deferredNames.add(entry.toolName);
        batch.push(tool);
      }
      if (batch.length) addedAt.set(i, batch);
    }
  }
  const items = [];
  let windowNumber = 0;
  let precedingResponseId;
  for (; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    const blocks = Array.isArray(message.content) ? message.content : [];
    switch (message.role) {
      case "system":
      case "developer": {
        const added = addedAt.get(index);
        const toolsItem = added && additionalToolsItem(thread, added);
        if (toolsItem) items.push(toolsItem);
        const text2 = joinText(message.content);
        if (text2.length > 0) items.push(messageItem(developerRole, text2));
        break;
      }
      case "user": {
        const window = !options.purpose && replayCheckpoint(message, {
          provider: options.provider,
          model: options.model,
          baseURL: settings.baseURL,
          source: settings.source
        }, userItems);
        if (window) {
          if (local) previousClock = window.clock;
          windowNumber = Math.max(windowNumber, window.windowNumber);
          precedingResponseId = void 0;
          for (const entry of window.output) {
            if (!window.sameModel && entry.type === "reasoning") continue;
            if ((!persistent || !window.sameModel) && isTimingItem(entry)) continue;
            if (entry.type === "function_call" && (!lite || !window.sameModel)) {
              const { namespace: _namespace, ...call } = entry;
              items.push(call);
            } else if (!window.sameModel && entry.type === "message" && entry.role === "assistant") {
              const { phase: _phase, ...message2 } = entry;
              items.push(message2);
            } else if (Array.isArray(entry.content) && entry.content.some((part) => part?.type === "codex_image")) {
              const content2 = entry.content.map((part) => {
                if (record(part).type !== "codex_image") return part;
                const resolved = options.restoredImages?.get(part);
                if (!resolved) throw Error("Codex 检查点图片尚未加载");
                return resolved;
              });
              items.push({ ...entry, content: content2 });
            } else items.push(entry);
          }
          const tail = messages[index + 1];
          if (window.coveredAnswer && tail?.role === "assistant" && fingerprint(tail) === window.coveredAnswer) index++;
          break;
        }
        const content = inputParts(blocks);
        if (content.length > 0) {
          const item = { type: "message", role: "user", content };
          items.push(item);
          if (userItems && (message.source == null || record(message.source).kind === "user")) {
            const durable = content.flatMap((part) => {
              if (part.type === "input_text") return [part];
              const attachment = part.type === "input_image" && options.imageRefs?.get(part);
              return attachment ? [{ type: "codex_image", attachment }] : [];
            });
            if (durable.length) userItems.push({ ...item, content: durable });
          }
        }
        break;
      }
      case "assistant": {
        const replay = options.purpose ? [] : replayBlocks(message.source, {
          provider: options.provider,
          model: options.model,
          baseURL: settings.baseURL,
          source: settings.source
        }, blocks);
        const response = record(record(record(message.source).replayState).response);
        const id = response.responseId;
        if (local && replay.length) {
          const clock = readClock(response.codexWsClock);
          if (clock) items.push(clockMessage(clock));
          previousClock = response.stopReason === "toolUse" ? clock : void 0;
        }
        precedingResponseId = replay.length && validId(id) ? id : void 0;
        for (const [i, block] of blocks.entries()) {
          if (persistent) items.push(...replayTiming(replay[i]?.codexWsBefore));
          if (block.type === "text" && block.text) {
            items.push(assistantText(block.text, readSignature(replay[i]?.textSignature).phase));
          } else if (block.type === "reasoning") {
            const item = reasoningItem(readSignature(replay[i]?.thinkingSignature));
            if (item) items.push(item);
          } else if (block.type === "tool-call") {
            const namespace = lite ? nonempty(replay[i]?.codexWsNamespace) : void 0;
            items.push({
              type: "function_call",
              call_id: wireCallId(block.id),
              name: block.name,
              ...namespace ? { namespace } : {},
              arguments: typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {})
            });
          }
          if (persistent) items.push(...replayTiming(replay[i]?.codexWsAfter));
        }
        break;
      }
      case "tool": {
        const parts = inputParts(blocks);
        let output = parts;
        if (!parts.length) output = message.isError ? "(tool error)" : "(no output)";
        else if (parts.length === 1 && parts[0].type === "input_text") output = parts[0].text;
        items.push({ type: "function_call_output", call_id: wireCallId(message.toolCallId ?? ""), output });
        break;
      }
      default:
        break;
    }
  }
  const defaultEffort = settings.effort !== "default" && (!efforts || efforts.includes(settings.effort)) ? settings.effort : void 0;
  const requested = options.reasoningEffort ?? defaultEffort ?? profile.reasoning;
  const effort = persistent ? void 0 : wireEffort(requested, effortMapping);
  const disabled = effortMapping === false || !effort && requested != null;
  const summary = disabled || persistent || effort === "none" || compat.supportsReasoningSummary === false || settings.summary === "none" ? void 0 : settings.summary ?? "auto";
  const reasoning = persistent ? { experimental: { persistent: { deadline: "24h" } } } : disabled ? void 0 : {
    ...effort ? { effort } : {},
    ...summary ? { summary } : {},
    ...lite ? { context: "all_turns" } : {}
  };
  const openAI = /^https:\/\/api\.openai\.com(?:\/|$)/i.test(settings.baseURL ?? "");
  const cutoff = summary && openAI && compat.concurrentReasoningSummaries !== false;
  const verbosity = compat.supportsVerbosity === false || settings.verbosity === "default" ? void 0 : settings.verbosity;
  const tier = settings.fast === "fast" ? "priority" : settings.fast === "ultrafast" ? "ultrafast" : void 0;
  const allowTier = !Array.isArray(compat.serviceTiers) || compat.serviceTiers.includes(tier);
  const hostedTools = persistent && !local ? [{ type: "clock" }] : [];
  if (items.some((item) => item.role === "user" && Array.isArray(item.content) && item.content.some((part) => record(part).type === "input_video_reference"))) {
    hostedTools.push({ type: "video_read", execution: "server" });
  }
  const declarations = [...tools, ...hostedTools];
  const prefix = [];
  if (lite) {
    const initialTools = additionalToolsItem(thread, [...tools.filter((tool) => !deferredNames.has(tool.name)), ...hostedTools]);
    if (initialTools) prefix.push(initialTools);
    if (instructions.length > 0) {
      const text2 = instructions.join("\n\n");
      prefix.push({
        type: "message",
        ...thread ? { id: idByContent(thread, "msg", text2) } : {},
        role: developerRole,
        content: [{ type: "input_text", text: text2 }]
      });
    }
  } else if (instructions.length > 0) {
    prefix.push(messageItem(developerRole, instructions.join("\n\n")));
  }
  if (prefix.length > 0) items.unshift(...prefix);
  if (items.length === 0) items.push(messageItem("user", "(empty request)"));
  const cacheMode = compat.promptCacheKeyMode;
  const body = {
    model: options.model,
    ...tier && allowTier ? { service_tier: tier } : {},
    store: false,
    input: items,
    tools: !lite && declarations.length > 0 ? declarations : void 0,
    tool_choice: "auto",
    parallel_tool_calls: !lite && compat.supportsParallelToolCalls !== false,
    ...cutoff ? { stream_options: { reasoning_summary_delivery: "sequential_cutoff" } } : {},
    include: ["reasoning.encrypted_content"],
    ...thread && profile.cacheRetention !== "none" && cacheMode !== "disabled" ? {
      prompt_cache_key: thread,
      ...settings.cacheTtl && settings.cacheTtl !== "default" && !options.purpose ? { prompt_cache_options: { ttl: settings.cacheTtl } } : {}
    } : {},
    // Output controls are DSH extensions, not implicit Codex model defaults.
    ...compat.supportsMaxOutputTokens === true && options.maxTokens !== void 0 ? { max_output_tokens: Math.max(16, Math.floor(options.maxTokens)) } : {},
    ...compat.supportsTemperature === true && options.temperature !== void 0 ? { temperature: options.temperature } : {},
    ...verbosity ? { text: { verbosity } } : {},
    ...reasoning && Object.keys(reasoning).length ? { reasoning } : {}
  };
  if (transport === "sse") body.stream = true;
  return { body: local ? codexClockBody(body) : body, requestId: thread ?? randomUUID3(), window: windowNumber, precedingResponseId, previousClock, responsesLite: lite };
}
function messageItem(role, text2) {
  return { type: "message", role, content: [{ type: "input_text", text: text2 }] };
}
function fileHandleText(attachment, readonlyPath) {
  const digest2 = String(attachment.attachmentId).slice(7, 15);
  const identity3 = `File ${JSON.stringify(attachment.name)} (${attachment.bytes} bytes, sha256:${digest2})`;
  if (readonlyPath === void 0) {
    return `[${identity3} was uploaded, but the current execution environment cannot access a readable path. Report that limitation if its contents are needed; do not claim to have read it.]`;
  }
  return `[${identity3}: verbatim read-only copy saved at ${JSON.stringify(readonlyPath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`;
}
var textOnlyImageText = (attachment) => `[image omitted because this model accepts text only; attachment sha256:${String(attachment.attachmentId).slice(7, 15)}]`;
async function projectOptions(options, { resolvePath, modelInfo: modelInfo2, readImage, imageLimits, readVideo }, settings) {
  const messages = [];
  const videos = /* @__PURE__ */ new Map();
  const images = /* @__PURE__ */ new Map();
  const imageRefs = /* @__PURE__ */ new Map();
  const restoredImages = /* @__PURE__ */ new Map();
  const lengths = [];
  let supportsImages;
  let changed = false;
  const projectImage = async (ref) => {
    options.signal?.throwIfAborted();
    supportsImages ??= (await modelInfo2()).inputModalities?.includes("image") ?? true;
    options.signal?.throwIfAborted();
    if (!supportsImages) return { type: "input_text", text: textOnlyImageText(ref) };
    let part = images.get(ref.attachmentId);
    if (!part) {
      const { data, mediaType } = await readImage(ref);
      const encoded = Buffer.from(data).toString("base64");
      part = { type: "input_image", image_url: `data:${mediaType};base64,${encoded}` };
      images.set(ref.attachmentId, part);
      imageRefs.set(part, ref);
    }
    lengths.push(part.image_url.length - part.image_url.indexOf(",") - 1);
    return part;
  };
  for (const message of options.messages) {
    options.signal?.throwIfAborted();
    if (!message) continue;
    if (settings && !options.purpose && message.role === "user") {
      const saved = replayCheckpoint(message, {
        provider: options.provider,
        model: options.model,
        baseURL: settings.baseURL,
        source: settings.source
      });
      for (const item of saved?.output ?? []) {
        if (!Array.isArray(item.content)) continue;
        for (const part of item.content) {
          if (part?.type !== "codex_image") continue;
          if (!imageRef(part.attachment)) throw Error("Codex 检查点图片引用损坏");
          restoredImages.set(part, await projectImage(part.attachment));
          changed = true;
        }
      }
    }
    let content = message.content;
    if (Array.isArray(content)) {
      let next = null;
      let videoIndex = 0;
      for (const [index, block] of message.content.entries()) {
        if (block?.type === "file") {
          next ??= content.slice(0, index);
          const ref = block.attachment;
          const source = record(record(message).source).kind;
          if (settings && readVideo && !options.purpose && message.role === "user" && (source === void 0 || source === "user" || source === "retry") && videoType(ref.name)) {
            const part = await readVideo(ref, settings, options.provider, options.sessionId, options.signal);
            next.push(part);
            const id = record(message).id;
            if (validId(id)) videos.set(part.file_id, { message: id, index: videoIndex++, name: ref.name });
          } else next.push({ type: "text", text: fileHandleText(ref, resolvePath(ref)) });
        } else if (block?.type === "image") {
          next ??= content.slice(0, index);
          options.signal?.throwIfAborted();
          const ref = block.attachment;
          if (block.offloaded === true) {
            next.push({ type: "text", text: `[image omitted to fit request image limits; attachment ${ref.attachmentId}]` });
            continue;
          }
          if (message.role !== "user" && message.role !== "tool") {
            throw new Error(`Unsupported image in ${message.role} message`);
          }
          const image = await projectImage(ref);
          next.push(image.type === "input_text" ? { type: "text", text: image.text } : image);
        } else {
          next?.push(block);
        }
      }
      if (next !== null) content = next;
    }
    if (content !== message.content) changed = true;
    messages.push(content === message.content ? message : { ...message, content });
  }
  if (lengths.length) checkImageLimits(lengths, imageLimits());
  const tools = Array.isArray(options.tools) && options.tools.some((tool) => tool?.deferLoading === true) ? options.tools.map((tool) => {
    if (tool?.deferLoading !== true) return tool;
    const { deferLoading: _deferLoading, ...rest } = tool;
    return rest;
  }) : options.tools;
  if (tools !== options.tools) changed = true;
  return changed ? { ...options, messages, tools, imageRefs, restoredImages, ...videos.size ? { videos } : {} } : options;
}
function imageRef(value) {
  const ref = record(value);
  return typeof ref.attachmentId === "string" && /^sha256:[a-f0-9]{64}$/.test(ref.attachmentId) && typeof ref.mediaType === "string" && /^image\/(png|jpeg|gif|webp)$/.test(ref.mediaType) && [ref.width, ref.height, ref.bytes].every((n) => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
}
function checkImageLimits(lengths, limits) {
  const positive = (value, fallback) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const maxImages = positive(limits.maxRequestImages, 50);
  const maxBytes = positive(limits.maxRequestImageBytes, 20 * 1024 * 1024);
  const quantum = positive(limits.imageOffloadCountQuantum, Math.min(10, maxImages));
  const excess = Math.max(0, lengths.length - maxImages);
  const minimum = Math.ceil(excess / quantum) * quantum;
  let bytes = lengths.reduce((sum, n) => sum + n, 0);
  let count2 = 0;
  while (count2 < lengths.length && (count2 < minimum || bytes > maxBytes)) {
    bytes -= lengths[count2++];
  }
  if (count2 > 0) {
    throw Object.assign(
      new Error(`Request images exceed the route budget; offload ${count2} oldest image occurrence(s).`),
      { code: "IMAGE_OFFLOAD_REQUIRED", offloadImages: count2 }
    );
  }
}

// src/features/stream.ts
var handoffs2 = /* @__PURE__ */ new WeakMap();
function combined(a, b) {
  if (!a || !b) return a ?? b;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...a.totalTokens != null && b.totalTokens != null ? { totalTokens: a.totalTokens + b.totalTokens } : {},
    ...a.cacheReadTokens != null || b.cacheReadTokens != null ? { cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) } : {},
    ...a.cacheWriteTokens || b.cacheWriteTokens ? { cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0) } : {},
    ...a.reasoningTokens || b.reasoningTokens ? { reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0) } : {}
  };
}
async function whileActive(pending, signal) {
  if (!signal) return pending;
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([pending, cancelled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
async function* interceptedStream(options, resolveRuntime, projection, onTransport, onRead, hostTurn, prepare, steering, attemptSignal = options.signal) {
  let secret;
  let transport;
  let workStarted = false;
  let budget;
  const handoffKey2 = JSON.stringify([hostTurn, options.sessionId, options.provider, options.model]);
  let pendingUsage;
  let previousUsage, continued = false, steered = false, followedUp = false;
  let fallback;
  let priorTokens, billed;
  const reads = /* @__PURE__ */ new Map();
  try {
    let recordRead2 = function(item) {
      if (!projected.videos || item.type !== "video_read_call" || item.execution === "client") return;
      const id = nonempty(item.file_id) ?? nonempty(item.video_id);
      const origin = id && projected.videos.get(id) || (projected.videos.size === 1 ? projected.videos.values().next().value : void 0);
      const read = { ...origin, start: item.start_seconds, end: item.end_seconds };
      if (!isVideoRead(read)) return;
      const key = nonempty(item.call_id) ?? nonempty(item.id) ?? JSON.stringify(read);
      if (reads.has(key) || reads.size >= 256) return;
      reads.set(key, read);
      onRead?.(read);
    };
    var recordRead = recordRead2;
    const { signal, sessionId, provider, purpose, model } = options;
    signal?.throwIfAborted();
    const runtime = await whileActive(resolveRuntime(), signal);
    signal?.throwIfAborted();
    const { settings } = runtime;
    transport = runtime.transport;
    if (settings.configurationError) {
      yield { type: "finish", reason: { kind: "error", failure: {
        message: settings.configurationError,
        code: "INVALID_CONFIGURATION"
      } } };
      return;
    }
    secret = settings.apiKey;
    const projected = await whileActive(projectOptions(options, projection, settings), signal);
    signal?.throwIfAborted();
    const turn = sessionId && !purpose ? hostTurn ?? turnKey(options.messages) : void 0;
    let clock;
    let request = buildCreateBody(settings, projected, { transport, profile: projection.profile });
    const newMapper = () => new ResponseStreamMapper({
      provider,
      model,
      baseURL: settings.baseURL,
      source: settings.source,
      persistent: settings.persistent && !purpose
    }, secret, record(request.body.stream_options).reasoning_summary_delivery === "sequential_cutoff");
    let mapper = newMapper();
    const items = [];
    if (attemptSignal && !purpose) {
      const saved = handoffs2.get(attemptSignal);
      if (saved?.key === handoffKey2) {
        budget = saved.budget;
        handoffs2.delete(attemptSignal);
      }
    }
    const content = [];
    let timer = new ResponseTimer(), timing;
    let finish;
    let requestPath;
    const send = (config) => {
      if (!clock && config.persistent && config.localClock && !purpose) {
        clock = sampleClock(request.body, request.previousClock, turn);
      }
      budget ??= new RetryBudget(config.streamMaxRetries ?? 5, runtime.transport);
      return runTransport(config, runtime.transport, {
        steering,
        budget,
        ...request,
        sessionId,
        provider,
        purpose,
        signal,
        turnKey: turn,
        onRecovery: onTransport?.recovery,
        resetPartial() {
          if (mapper.blockCount || mapper.hasPendingTool || continued) return false;
          items.length = 0;
          mapper = newMapper();
          pendingUsage = void 0;
          workStarted = false;
          if (reads.size) {
            reads.clear();
            onRead?.(null);
          }
          return true;
        },
        onReady: !continued && prepare ? ((route) => {
          try {
            prepare(config, route);
          } catch {
          }
        }) : void 0,
        onTransport(mode, path) {
          timer = new ResponseTimer();
          requestPath = path;
          onTransport?.(mode, path);
        }
      });
    };
    async function* events() {
      let current = settings;
      for (; ; ) {
        let next;
        try {
          for await (const event of send(current)) {
            signal?.throwIfAborted();
            if (event.type === "response.output_item.done") items.push(record(event.item));
            if (isBoundary(event)) items.length = 0;
            if (purpose || steered || !mapper.shouldFollowUp(event)) {
              yield event;
              continue;
            }
            const segment = completedSegment(event, items);
            const output = projectCompletedOutput(segment);
            if (!segment?.id || !output) {
              throw new TransportError("Invalid follow-up response", { code: "MALFORMED_RESPONSE" });
            }
            next = {
              ...request,
              precedingResponseId: segment.id,
              body: { ...request.body, input: [...request.body.input, ...output] }
            };
            yield followUpBoundary(event);
          }
          if (!next) return;
          signal?.throwIfAborted();
          request = next;
          budget = void 0;
          items.length = 0;
        } catch (error) {
          if (continued) throw error;
          current = error instanceof LiteRejected ? useStandardResponses(current, error) : useLocalClock(current, error);
          signal?.throwIfAborted();
          request = buildCreateBody(current, projected, { transport: runtime.transport, profile: projection.profile });
          items.length = 0;
          mapper = newMapper();
        }
      }
    }
    for await (const event of events()) {
      signal?.throwIfAborted();
      timer.observe(event);
      const bufferingNow = buffering(event);
      if (bufferingNow !== void 0) onTransport?.recovery?.(bufferingNow ? { kind: "buffering" } : null);
      if (isBoundary(event)) timer = new ResponseTimer();
      else if (terminalType(event) === "completed") {
        timing = timer.finish(nonempty(record(event.response).id), usageOf(mergeUsage(pendingUsage, eventUsage(event)))?.outputTokens);
      }
      const failedPredecessor = failedSteerPredecessor(event);
      workStarted ||= hasResponseWork(event) || !!failedPredecessor;
      fallback ??= steerFallback(event);
      if (projected.videos) {
        recordRead2(record(event.item));
        const finalOutput = record(event.response).output;
        if (Array.isArray(finalOutput)) for (const value of finalOutput) recordRead2(record(value));
      }
      if (failedPredecessor) {
        previousUsage = combined(previousUsage, usageOf(mergeUsage(pendingUsage, eventUsage(failedPredecessor))));
        pendingUsage = void 0;
      } else if (isBoundary(event)) {
        continued = true;
        steered ||= event.type === "codex-ws/steered";
        followedUp ||= event.type === "codex-ws/follow-up";
        previousUsage = combined(previousUsage, usageOf(mergeUsage(pendingUsage, eventUsage(event))));
        priorTokens = previousUsage?.totalTokens;
        pendingUsage = void 0;
      } else pendingUsage = mergeUsage(pendingUsage, eventUsage(event));
      for (const chunk of mapper.handleEvent(event)) {
        signal?.throwIfAborted();
        if (chunk.type === "finish") finish = chunk;
        else {
          if (chunk.type === "block-end") content[chunk.index] = chunk.block;
          if (chunk.type === "usage") {
            const usage2 = combined(previousUsage, usageOf(pendingUsage) ?? chunk.usage);
            billed = usage2.totalTokens;
            previousUsage = pendingUsage = void 0;
            yield { ...chunk, usage: usage2 };
          } else yield chunk;
        }
      }
      if (finish?.type === "finish" && finish.reason.kind !== "stop" && finish.reason.kind !== "tool-calls") break;
    }
    signal?.throwIfAborted();
    if (!purpose && sessionId && finish?.type === "finish" && finish.replayState) {
      const replay = finish.replayState;
      const response = { ...record(replay.response), codexWsPath: requestPath };
      if (timing) {
        response.codexWsTiming = timing;
        onTransport?.timing?.(timing);
      }
      if (clock) response.codexWsClock = clock;
      const { body } = request;
      if (reads.size) response.codexWsVideoReads = [...reads.values()];
      const id = nonempty(response.responseId);
      if (continued) {
        if (steered) response.codexWsSteered = true;
        if (followedUp) response.codexWsFollowUp = true;
        const total = billed ?? combined(previousUsage, usageOf(pendingUsage))?.totalTokens;
        if (total && priorTokens && priorTokens < total) {
          response[followedUp ? "codexWsSegmentUsage" : "codexWsSteerUsage"] = { total, priorTokens };
        }
      }
      if (fallback) response.codexWsSteerFallback = fallback;
      if (!continued && !fallback && body.prompt_cache_key && finish.reason.kind === "stop" && id && content.length && replay.blocks?.length === content.length) {
        response.codexWsBinding = answerBinding(settings, provider, body, id, content, replay.blocks);
      }
      finish = { ...finish, replayState: { ...replay, response } };
    }
    const usage = combined(previousUsage, usageOf(pendingUsage));
    if (usage) yield { type: "usage", usage };
    finish ??= errorFinish(new TransportError("Stream ended without a terminal response event", { code: "STREAM_CLOSED" }));
    yield guardReplay(finish, workStarted);
  } catch (error) {
    if (options.signal?.aborted) {
      yield abortedFinish();
      return;
    }
    if (error instanceof Error && "code" in error && error.code === "IMAGE_OFFLOAD_REQUIRED" && "offloadImages" in error && typeof error.offloadImages === "number") {
      const { code, message, offloadImages } = error;
      yield { type: "finish", reason: { kind: "error", failure: { code, message, offloadImages } } };
      return;
    }
    if (error instanceof TransportError && error.phase === "connect" && transport === "websocket") {
      error.message += " — WebSocket 连接失败，当前渠道设为仅 WebSocket";
    }
    if (error instanceof TransportError) {
      workStarted ||= error.workStarted;
      pendingUsage = mergeUsage(pendingUsage, error.usage);
    }
    if (error instanceof TransportError && error.retryAtHost && !continued) {
      if (attemptSignal && budget && !options.purpose) handoffs2.set(attemptSignal, { key: handoffKey2, budget });
      const failure = { code: "TRANSPORT", message: safeMessage(error.message, secret) };
      yield { type: "finish", reason: { kind: "error", failure } };
      return;
    }
    const usage = combined(previousUsage, usageOf(pendingUsage));
    if (usage) yield { type: "usage", usage };
    yield guardReplay(errorFinish(error, { secret }), workStarted || continued);
  } finally {
    if (reads.size) onRead?.(null);
  }
}

// src/host/compaction.ts
import { AsyncLocalStorage } from "node:async_hooks";

// src/features/retention.ts
var RETAINED_TOKENS = 64e3;
var IMAGE_TOKENS = Math.ceil(7373 / 4);
var textTokens = (text2) => Math.ceil(Buffer.byteLength(text2) / 4);
function truncate(text2, tokens) {
  const bytes = Buffer.from(text2);
  let left = tokens * 2, right = bytes.length - left;
  while ((bytes[left] & 192) === 128) left--;
  while ((bytes[right] & 192) === 128) right++;
  const marker = `…${Math.ceil(bytes.length / 4) - tokens} tokens truncated…`;
  return bytes.toString("utf8", 0, left) + marker + bytes.toString("utf8", right);
}
function partTokens(part) {
  if (part.type === "input_image" || part.type === "codex_image") return IMAGE_TOKENS;
  return typeof part.text === "string" ? textTokens(part.text) : 0;
}
function hiddenTokens(items) {
  let tokens = 0;
  for (const item of items) {
    if (item.type === "compaction" || item.type === "reasoning") {
      if (typeof item.encrypted_content === "string") tokens += Math.ceil(Buffer.byteLength(item.encrypted_content) / 12);
      if (item.type === "reasoning" && Array.isArray(item.summary)) {
        for (const part of item.summary) tokens += partTokens(record(part));
      }
    } else if (item.type === "message") {
      const isUser = item.role === "user";
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          const entry = record(part);
          if (entry.type === "codex_image" || entry.type === "input_image") tokens += IMAGE_TOKENS;
          else if (!isUser && typeof entry.text === "string") tokens += textTokens(entry.text);
        }
      } else if (!isUser && typeof item.content === "string") {
        tokens += textTokens(item.content);
      }
    } else if (item.type === "function_call") {
      if (typeof item.name === "string") tokens += textTokens(item.name);
      if (typeof item.arguments === "string") tokens += textTokens(item.arguments);
    } else if (item.type === "function_call_output") {
      if (typeof item.output === "string") tokens += textTokens(item.output);
      else if (Array.isArray(item.output)) {
        for (const part of item.output) tokens += partTokens(record(part));
      }
    } else if (Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === "codex_image" || part?.type === "input_image") tokens += IMAGE_TOKENS;
      }
    }
  }
  return tokens;
}
function retainedUsers(userItems, budget = RETAINED_TOKENS) {
  const retained = [];
  for (let i = userItems.length - 1; i >= 0 && budget > 0; i--) {
    const item = userItems[i];
    if (item.type !== "message" || item.role !== "user" || !Array.isArray(item.content)) continue;
    const parts = item.content;
    const content = parts.filter((part) => isRecord(part) && (part.type === "codex_image" || part.type === "input_text" && typeof part.text === "string"));
    if (!content.length) continue;
    const cost = Math.max(1, content.reduce((sum, part) => sum + partTokens(part), 0));
    if (cost <= budget) {
      retained.push(content.length === parts.length ? item : { ...item, content });
      budget -= cost;
      continue;
    }
    const media = content.some((part) => part.type === "codex_image");
    const boundary = [];
    for (const part of media ? content.reverse() : content) {
      if (!budget) break;
      const charge = partTokens(part);
      if (charge <= budget) boundary.push(part);
      else if (typeof part.text === "string") boundary.push({ ...part, text: truncate(part.text, budget) });
      budget = Math.max(0, budget - charge);
    }
    if (boundary.length) retained.push({ ...item, content: media ? boundary.reverse() : boundary });
    break;
  }
  return retained.reverse();
}
function trimToolSuffix(input, excess) {
  const replacement = "Output exceeded the available model context and was truncated";
  const result = input.slice();
  for (let i = result.length - 1; i >= 0 && excess > 0; --i) {
    const item = result[i];
    if (item.type !== "function_call_output") break;
    const cost = typeof item.output === "string" ? textTokens(item.output) : Array.isArray(item.output) ? item.output.reduce((total, part) => total + partTokens(record(part)), 0) : 0;
    excess -= cost - textTokens(replacement);
    result[i] = { ...item, output: replacement };
  }
  return excess > 0 ? void 0 : result;
}

// src/features/compact.ts
function unsupportedTrigger(code, message, status) {
  if (status && ![400, 422].includes(status)) return false;
  const reason = `${String(code)} ${message}`;
  return /compaction_trigger/i.test(reason) && /unsupported|not supported|invalid|unknown|unrecognized|not allowed|unexpected/i.test(reason);
}
function continuationTail(settings, { provider, model }, prefix, answer) {
  if (answer?.role !== "assistant" || !answer.content.every((b) => b.type === "text" || b.type === "reasoning")) return;
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source };
  const blocks = replayBlocks(answer.source, route, answer.content);
  if (!blocks.length) return;
  const response = record(record(answer.source.replayState).response);
  const responseId = nonempty(response.responseId);
  if (!responseId || response.stopReason !== "stop") return;
  const { body } = buildCreateBody({ ...settings, standardResponses: true }, { provider, model, messages: [answer] }, { transport: settings.transport });
  if (!body.input.some((item) => item.role === "assistant")) return;
  const original2 = settings.localClock && readClock(response.codexWsClock) ? { ...prefix, input: [...prefix.input, body.input[0]] } : prefix;
  const bound = typeof response.codexWsBinding === "string" && response.codexWsBinding === answerBinding(settings, provider, original2, responseId, answer.content, blocks);
  return { responseId, items: body.input, bound };
}
async function v2(settings, options, request, phase, answer, turnKey2) {
  const { body, requestId, window, precedingResponseId, responsesLite } = request;
  const { provider, sessionId, signal } = options;
  const cacheKey = body.prompt_cache_key;
  const tail = cacheKey ? continuationTail(settings, options, body, answer) : void 0;
  const input = tail?.bound ? [...body.input, ...tail.items] : body.input;
  const done = [];
  let completed;
  let usage;
  let requestPath;
  let workStarted = false;
  const runSettings = phase === "post_turn" ? { ...settings, streamMaxRetries: Math.min(settings.streamMaxRetries ?? 5, 2) } : settings;
  try {
    for await (const event of runTransport(runSettings, settings.transport, {
      provider,
      sessionId,
      signal,
      requestId,
      window,
      precedingResponseId,
      responsesLite,
      compactionPhase: phase ?? (turnKey2 ? "mid_turn" : "standalone_turn"),
      compactionTail: tail,
      turnKey: turnKey2,
      bounded: !turnKey2 || phase === "post_turn",
      resetPartial() {
        done.length = 0;
        usage = void 0;
        workStarted = false;
        return true;
      },
      onTransport: (_, path) => {
        requestPath = path;
      },
      body: { ...body, input: [...input, { type: "compaction_trigger" }] }
    })) {
      workStarted ||= hasResponseWork(event);
      usage = mergeUsage(usage, eventUsage(event));
      if (event.type === "response.output_item.done" && isRecord(event.item)) done.push(event.item);
      const terminal = terminalType(event);
      if (!terminal) continue;
      if (terminal !== "completed") {
        const failure = providerFailure(event, settings.apiKey);
        if (terminal === "failed" && !workStarted && unsupportedTrigger(eventError(event).code, failure.message, failure.status)) return;
        throw Error("Codex 远程压缩失败：" + failure.message);
      }
      completed = record(event.response);
    }
  } catch (error) {
    if (error instanceof TransportError) {
      if (!workStarted && !error.workStarted && error.status && unsupportedTrigger(error.code, error.message, error.status)) return;
      throw Error("Codex 远程压缩失败：" + safeMessage(error.message, settings.apiKey));
    }
    throw error;
  }
  if (!completed || !requestPath) throw Error("Codex 远程压缩流提前结束");
  const snapshot = Array.isArray(completed.output) ? completed.output.filter(isRecord) : [];
  const streamed = done.filter((item) => item.type === "compaction");
  const final = snapshot.filter((item) => item.type === "compaction");
  const items = streamed.length ? streamed : final;
  if (items.length !== 1 || !isCompaction(items[0]) || final.length > 1 || final.length === 1 && (!isCompaction(final[0]) || final[0].encrypted_content !== items[0].encrypted_content)) {
    throw Error("Codex 远程压缩未返回唯一有效的加密检查点");
  }
  const checkpoint = [items[0]];
  if (settings.persistent) {
    const deadline = [...done, ...snapshot].find((item) => item.type === "reasoning_deadline");
    const timing = deadline && timingItem(deadline);
    if (timing) checkpoint.push(timing);
  }
  const coveredAnswer = answer && tail && (tail.bound || requestPath === "ws-delta") ? fingerprint(answer) : void 0;
  return { output: checkpoint, usage, requestPath, coveredAnswer };
}
function echoesHead(item, head) {
  if (!head || item?.type !== "message" || item.role !== "developer" && item.role !== "system") return false;
  const parts = item.content;
  return parts === head || Array.isArray(parts) && parts.length === 1 && record(parts[0]).type === "input_text" && record(parts[0]).text === head;
}
async function standalone(settings, body, head, signal, requestId, provider, sessionId) {
  const { model, input, tools, reasoning, service_tier, prompt_cache_key } = body;
  const response = await fetch(`${settings.sseUrl}/compact`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: { ...requestHeaders(settings, { body, requestId, sessionId, provider }), "content-type": "application/json" },
    body: JSON.stringify({ model, input, tools, reasoning, service_tier, prompt_cache_key })
  });
  if (!response.ok) {
    if (settings.persistent && !settings.localClock && [400, 422].includes(response.status)) {
      const failure = record(await response.json().catch(() => null));
      if (!hasResponseWork({ ...failure, type: "error" }) && clockRejected(body, record(failure.error).message, response.status)) {
        return standalone({ ...settings, localClock: true }, codexClockBody(body), head, signal, requestId, provider, sessionId);
      }
    } else await response.body?.cancel();
    throw Error(`Codex /responses/compact: HTTP ${response.status}`);
  }
  const result = record(await response.json().catch(() => null));
  if (result.error || result.status && result.status !== "completed" || !Array.isArray(result.output) || !result.output.every(isRecord)) {
    throw Error("Codex /responses/compact 返回了无效的压缩窗口");
  }
  const output = echoesHead(result.output[0], head) ? result.output.slice(1) : result.output;
  return { output, usage: result.usage, requestPath: "compact" };
}
async function remoteSummary(settings, options, projection, answer, turnKey2, plan = {}) {
  if (settings.configurationError) throw Error(settings.configurationError);
  const projected = await projectOptions({ ...options, purpose: void 0 }, projection, settings);
  let current = settings;
  for (; ; ) {
    try {
      return await compactProjected(current, options, projected, projection, answer, turnKey2, plan);
    } catch (error) {
      current = error instanceof LiteRejected ? useStandardResponses(current, error) : useLocalClock(current, error);
    }
  }
}
async function compactProjected(settings, options, projected, projection, answer, turnKey2, plan) {
  const { provider, model } = options;
  const userItems = [];
  const request = buildCreateBody(settings, projected, { transport: settings.transport, profile: projection.profile, userItems });
  const { body, requestId, window } = request;
  if (plan.excessTokens) {
    const trimmed = trimToolSuffix(body.input, plan.excessTokens);
    if (!trimmed) throw Error("裁剪末尾工具结果后仍超出 Codex 压缩窗口");
    body.input = trimmed;
  }
  const signal = options.signal ?? new AbortController().signal;
  signal.throwIfAborted();
  let result = await v2(settings, options, request, plan.phase, answer, turnKey2);
  if (result) {
    result.output = [...retainedUsers(userItems), ...result.output];
  } else {
    if (plan.speculative) throw Error("此渠道不支持 V2 预压缩");
    signal.throwIfAborted();
    const head = projected.messages[0];
    const instructions = head?.role === "system" ? systemText(head.content) || void 0 : void 0;
    const standaloneBody = request.responsesLite ? buildCreateBody({ ...settings, standardResponses: true }, projected, { transport: "sse", profile: projection.profile }).body : body;
    if (request.responsesLite && plan.excessTokens) {
      const trimmed = trimToolSuffix(standaloneBody.input, plan.excessTokens);
      if (!trimmed) throw Error("裁剪末尾工具结果后仍超出 Codex 压缩窗口");
      standaloneBody.input = trimmed;
    }
    result = await standalone(
      settings,
      standaloneBody,
      instructions,
      AbortSignal.any([signal, AbortSignal.timeout(settings.streamIdleTimeoutMs)]),
      requestId,
      provider,
      options.sessionId
    );
  }
  signal.throwIfAborted();
  if (settings.persistent && !result.output.some((item) => item.type === "reasoning_deadline")) {
    const latest = [...body.input].reverse().find((item) => item.type === "reasoning_deadline");
    const cutoff = latest && timingItem(latest);
    if (cutoff) result.output.push(cutoff);
  }
  const route = { provider, model, baseURL: settings.baseURL, source: settings.source };
  const usage = usageOf(result.usage);
  const summary = [checkpointBlock(route, result.output, result.requestPath, window + 1, result.coveredAnswer, request.previousClock)];
  if (plan.selectionTokens !== void 0 && hiddenTokens(result.output) + textTokens(summary[0].text) >= plan.selectionTokens) {
    throw Error("Codex 加密检查点已达到原选区大小，保留原历史");
  }
  return { provider, model, summary, ...usage ? { usage } : {} };
}

// src/host/pressure.ts
function pendingTokens(messages) {
  let tokens = 0;
  for (const message of messages) {
    if (message.role !== "user" || message.source && message.source.kind !== "user") continue;
    for (const block of message.content) if (block.type === "text") tokens += textTokens(block.text);
  }
  return tokens;
}
function checkpointCost(message) {
  const output = message && checkpointData(message)?.output;
  return Array.isArray(output) && output.every(isRecord) ? hiddenTokens(output) : 0;
}
function pressureRange(session, price, capacity, overflow, step, targetCapacity = capacity, thresholdPercent = 90) {
  const nodes = session.surface?.nodes, prices = price.nodes;
  if (!nodes || !prices || prices.length !== nodes.length || !Number.isSafeInteger(capacity) || capacity <= 0) return;
  if (!nodes.length) return null;
  const first = session.eventAt(nodes[0])?.type === "system/message" ? 1 : 0;
  let end = -1, selected = 0, running = 0, hidden = 0, unanchored = 0;
  let lastAssistant;
  const open = /* @__PURE__ */ new Set();
  for (let i = first; i < nodes.length; i++) {
    const event = session.eventAt(nodes[i]);
    if (!event || prices[i].seq !== nodes[i]) return;
    running += prices[i].tokens;
    if (event.type === "user/message") {
      const cost = checkpointCost(session.deriveEventMessage?.(event));
      hidden += cost;
      unanchored += cost;
      continue;
    }
    const message = event.data.message;
    if (event.type === "assistant/message") {
      if (message?.role !== "assistant" || open.size) return null;
      lastAssistant = message;
      unanchored = 0;
      for (const block of message.content) {
        if (block.type !== "tool-call") continue;
        if (open.has(block.id)) return null;
        open.add(block.id);
      }
    } else if (event.type === "tool/result") {
      if (message?.role !== "tool" || !open.delete(message.toolCallId)) return null;
    } else continue;
    if (!open.size) {
      end = i;
      selected = running + hidden;
    }
  }
  if (end < first || open.size) return null;
  const anchored = price.baseline?.kind === "usage";
  let measured = price.totalTokens;
  if (anchored && lastAssistant?.role === "assistant") {
    const source = record(lastAssistant.source), response = record(record(source.replayState).response);
    const { total, priorTokens } = record(response.codexWsSegmentUsage ?? response.codexWsSteerUsage);
    if ((response.codexWsSteered === true || response.codexWsFollowUp === true) && total === price.baseline?.tokens && typeof total === "number" && typeof priorTokens === "number" && Number.isSafeInteger(priorTokens) && priorTokens > 0 && priorTokens < total && source.provider === session.requestHeader()?.config.provider) {
      measured = Math.max(price.surfaceTokens ?? 0, measured - priorTokens);
    }
  }
  const current = measured + (anchored ? unanchored : hidden);
  const pending = step?.step === 1 ? pendingTokens(step.messages) : 0;
  if (!overflow && current + pending < Math.floor(targetCapacity * thresholdPercent / 100)) return null;
  const omitted = running + hidden - selected;
  const toolTail = session.eventAt(nodes[end])?.type === "tool/result";
  const excess = Math.max(0, current - omitted - Math.floor(capacity * 95 / 100));
  return { start: nodes[first], end: nodes[end], plan: {
    phase: targetCapacity < capacity ? "model_downshift" : step?.step === 1 || !step && !toolTail ? "pre_turn" : "mid_turn",
    selectionTokens: selected,
    excessTokens: toolTail ? excess : 0
  } };
}
function manualSelectionTokens(session, messages, price) {
  const nodes = session.surface?.nodes, prices = price?.nodes;
  const history = session.deriveMessages?.();
  if (!nodes || !prices || !history || nodes.length !== prices.length || nodes.length !== history.length || !messages.every((message, index) => message === history[index])) return;
  const first = session.eventAt(nodes[0])?.type === "system/message" ? 1 : 0;
  return prices.slice(first, messages.length).reduce((sum, node, i) => sum + node.tokens + checkpointCost(messages[first + i]), 0);
}

// src/shared/decorate.ts
function decorate(target, key, method) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value: method, writable: true, configurable: true });
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== method) return;
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  };
}

// src/host/post-turn.ts
function completedTurnKey(session, id, turn, hasBoundary) {
  if (hasBoundary && typeof turn === "number") {
    for (let seq = session.seq - 1; seq >= 0; seq--) {
      const entry = session.eventAt(seq);
      if (entry?.type === "turn/start" && entry.data.turn === turn) return `${id}:${seq}`;
    }
  }
  const messages = session.deriveMessages?.();
  return messages ? turnKey(messages) : void 0;
}
function registerPostTurn(ctx, state, compact) {
  const jobs = /* @__PURE__ */ new Map();
  ctx.effect(() => {
    const unsubscribe = state.onChange((provider, _before, _after, model) => {
      for (const job of jobs.values()) if (job.provider === provider && (!model || model === job.model)) job.controller.abort();
    });
    return () => {
      unsubscribe();
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
    };
  }, "codex-ws: cancel idle compaction");
  ctx.on("session/event", (session, event) => {
    const job = jobs.get(session);
    if (job && ["agent/inbox/spliced", "model/selection", "turn/start", "session/end-seed", "request/header"].includes(event.type)) {
      job.controller.abort();
    }
    if (event.type !== "turn/end" || record(record(event.data).reason).kind !== "completed") return;
    const id = session.id, config = session.requestHeader?.()?.config;
    if (!id || !config) return;
    const { provider, model } = config;
    const prefs = state.preferences(provider), threshold = prefs.postTurnCompactPercent;
    if (!prefs.enabled || !prefs.remoteCompact || !threshold) return;
    const agents = ctx.get("agents"), agent = agents?.get(id);
    if (!agents || !agent || agent.session !== session || agent.inbox?.nextStep.length || agent.inbox?.nextTurn.length) return;
    const last = session.surface?.nodes.at(-1);
    const answer = last === void 0 ? void 0 : session.eventAt(last);
    const turnNumber = record(event.data).turn;
    if (answer?.type !== "assistant/message" || answer.data.turn !== turnNumber) return;
    const source = record(answer.data.message?.source);
    if (source.provider !== provider || source.model !== model || !record(record(source.replayState).response).codexWsPath) return;
    const routeTurnKey = completedTurnKey(session, id, turnNumber, typeof agents.turnBoundaryOf === "function");
    const controller = new AbortController();
    job?.controller.abort();
    jobs.set(session, { provider, model, controller });
    const run = async () => {
      if (controller.signal.aborted) return;
      if (agent.whenIdle) await whileActive(agent.whenIdle(), controller.signal);
      const current = agent.model?.current();
      if (controller.signal.aborted || agents.get(id) !== agent || agent.session !== session || agent.status !== "idle" || current?.provider !== provider || current.model !== model || agent.inbox?.nextStep.length || agent.inbox?.nextTurn.length || session.surface?.nodes.at(-1) !== last || !state.routes().some((route) => route.provider === provider)) return;
      const meter = ctx.get("tokenMeter"), capacity = meter?.contextPressure(session).contextWindow;
      if (!meter || !capacity || !pressureRange(session, meter.measure(session), capacity, false, void 0, capacity, threshold)) return;
      await compact(agent, id, controller.signal, routeTurnKey);
    };
    setImmediate(() => {
      void run().catch(() => {
      }).finally(() => {
        if (jobs.get(session)?.controller === controller) jobs.delete(session);
      });
    });
  });
}

// src/host/async-compact.ts
function plainSuffix(messages) {
  return messages.length > 0 && messages.every((message) => (message.role === "assistant" || message.role === "tool") && Array.isArray(message.content) && message.content.every((block) => block.type === "text" || block.type === "reasoning" || block.type === "tool-call"));
}
function splicePreparedSuffix(result, suffix, settings, route, model, sessionId, selectionTokens) {
  const block = result.summary[0];
  const projected = buildCreateBody({ ...settings, localClock: false }, {
    provider: route.provider,
    model,
    sessionId,
    messages: [...suffix]
  }, { transport: settings.transport, profile: route.profile }).body.input.filter((item) => item.type !== "additional_tools" && item.role !== "user");
  if (!projected.length) return;
  const output = [...block.codexWs.output, ...projected];
  if (selectionTokens !== void 0 && hiddenTokens(output) + textTokens(block.text) >= selectionTokens) return;
  return { ...result, summary: [{ ...block, codexWs: { ...block.codexWs, output, prepared: true } }] };
}
function identity(settings, route, model) {
  return fingerprint([
    poolKey(settings, void 0, route.provider, void 0, model),
    route.profile,
    settings.persistent,
    settings.localClock,
    settings.fast,
    settings.verbosity,
    settings.cacheTtl,
    settings.responsesLite,
    settings.standardResponses,
    settings.effort,
    settings.summary
  ]);
}
function digest(session, input) {
  return fingerprint([session.requestHeader()?.config, input.tools, input.messages]);
}
function registerAsyncCompaction(ctx, state, project, clientFor) {
  const candidates = /* @__PURE__ */ new Map();
  const drop = (session) => {
    const job = candidates.get(session);
    if (!job) return;
    candidates.delete(session);
    clearTimeout(job.timer);
    job.controller.abort();
  };
  ctx.effect(() => {
    const off = state.onChange((provider, _before, _after, model) => {
      for (const [session, job] of candidates) if (provider === job.provider && (!model || job.model === model)) drop(session);
    });
    return () => {
      off();
      for (const session of candidates.keys()) drop(session);
    };
  }, "codex-ws: cancel speculative summaries");
  ctx.on("agent/disposed", ({ agent }) => {
    if (agent.session) drop(agent.session);
  });
  ctx.on("session/event", (session, event) => {
    if (!candidates.has(session)) return;
    if (["model/selection", "session/end-seed", "compaction/end"].includes(event.type) || event.type === "turn/end" && record(record(event.data).reason).kind !== "completed") drop(session);
  });
  function current(session, job) {
    const nodes = session.surface?.nodes, agent = session.id && ctx.get("agents")?.get(session.id);
    const selection = agent && agent.model?.current();
    return agent && agent.session === session && selection && selection.provider === job.provider && selection.model === job.model && samePreferences(state.preferences(job.provider), job.prefs, job.model) && nodes && job.nodes.every((seq, i) => nodes[i] === seq) && !job.controller.signal.aborted;
  }
  function start(options, route, prefs, settings, { key, turn, window, contextWindowId }) {
    const { sessionId, provider, model } = options;
    if (!sessionId || options.purpose || !prefs.enabled || !prefs.asyncCompact || !prefs.remoteCompact || !samePreferences(state.preferences(provider), prefs, model) || options.signal?.aborted) return;
    const agent = ctx.get("agents")?.get(sessionId), session = agent?.session;
    const selected = agent?.model?.current(), header = session?.requestHeader(), nodes = session?.surface?.nodes;
    if (!session || !nodes?.length || agent?.status !== "running" || selected?.provider !== provider || selected.model !== model || header?.config.provider !== provider || header.config.model !== model) return;
    const old = candidates.get(session);
    if (old && current(session, old)) return;
    drop(session);
    const meter = ctx.get("tokenMeter"), capacity = meter?.contextPressure(session).contextWindow;
    if (!meter || !capacity) return;
    const price = meter.measure(session);
    const range = pressureRange(session, price, capacity, false, void 0, capacity, prefs.asyncCompactPercent ?? 65);
    const messages = range && session.deriveMessages?.();
    if (!messages || messages.length !== nodes.length || range.plan.excessTokens) return;
    let checkpoint = messages.length - 1;
    while (checkpoint >= 0 && !checkpointData(messages[checkpoint])) checkpoint--;
    if (checkpoint >= 0 && !messages.some((message, i) => i > checkpoint && message.role === "assistant" && nodes[i] > nodes[checkpoint])) return;
    const selectionTokens = manualSelectionTokens(session, messages, price);
    if (!selectionTokens) return;
    const controller = new AbortController();
    const { signal } = clientFor(sessionId, controller.signal);
    const input = { messages: [...messages], tools: header.tools && [...header.tools] };
    const job = {
      provider,
      model,
      prefs,
      nodes: [...nodes],
      digest: digest(session, input),
      identity: identity(settings, route, model),
      controller,
      timer: setTimeout(() => drop(session), 6e5),
      result: Promise.resolve(void 0)
    };
    job.timer.unref();
    candidates.set(session, job);
    const isolated = mountSocketPool();
    const turnKey2 = turn.key ?? turn.id;
    isolated.pool.sessions.set(key, {
      provider,
      sessionId,
      initialized: true,
      http: false,
      turn: { ...turn, key: turnKey2 },
      window,
      contextWindowId
    });
    const backgroundTransport = prefs.transport === "websocket" ? "websocket" : "sse";
    const config = {
      ...settings,
      transport: backgroundTransport,
      socketPool: isolated.pool,
      streamMaxRetries: 0,
      requestMaxRetries: 0,
      unboundedConnectionRetries: false,
      rememberLocalClock: void 0
    };
    job.result = Promise.resolve().then(() => {
      signal.throwIfAborted();
      const request = { ...header.config, ...input, sessionId, purpose: "compaction", signal };
      return remoteSummary(
        config,
        request,
        project(route, model, signal),
        void 0,
        turnKey2,
        { phase: "mid_turn", speculative: true, selectionTokens }
      );
    }).catch(() => void 0).finally(isolated.dispose);
  }
  function prefixEnd(session, start2, end) {
    const job = candidates.get(session), last = job?.nodes.at(-1);
    const nodes = session.surface?.nodes;
    if (!job || !nodes || last === void 0 || !current(session, job)) return end;
    if (nodes.indexOf(start2) >= job.nodes.length || nodes.indexOf(end) < job.nodes.length - 1) return end;
    const messages = session.deriveMessages?.().slice(0, job.nodes.length);
    if (!messages || digest(session, { messages, tools: session.requestHeader()?.tools }) !== job.digest) {
      drop(session);
      return end;
    }
    return last;
  }
  async function take(session, route, model, settings, input, signal, allowSuffix = false) {
    const job = candidates.get(session);
    if (!job) return;
    try {
      if (!current(session, job) || job.identity !== identity(settings, route, model)) return;
      const exact = job.digest === digest(session, input);
      const suffix = !exact && allowSuffix && input.messages.length > job.nodes.length && job.digest === digest(session, { messages: input.messages.slice(0, job.nodes.length), tools: input.tools }) && plainSuffix(input.messages.slice(job.nodes.length)) ? input.messages.slice(job.nodes.length) : void 0;
      if (!exact && !suffix) return;
      const result = await whileActive(job.result, signal);
      signal.throwIfAborted();
      if (!current(session, job)) throw Error("预压缩已取消");
      if (!result) return;
      if (exact) {
        if (job.digest !== digest(session, input)) return;
        const block = result.summary[0];
        return { ...result, summary: [{ ...block, codexWs: { ...block.codexWs, prepared: true } }] };
      }
      if (!suffix || job.digest !== digest(session, { messages: input.messages.slice(0, job.nodes.length), tools: input.tools })) return;
      const selectionTokens = manualSelectionTokens(session, input.messages, ctx.get("tokenMeter")?.measure(session));
      return splicePreparedSuffix(result, suffix, settings, route, model, session.id, selectionTokens);
    } finally {
      if (candidates.get(session) === job) drop(session);
    }
  }
  return { start, prefixEnd, take };
}

// src/host/compaction.ts
function retainedAnswer(session, input) {
  const history = session.deriveMessages?.();
  if (!history || history.length !== input.messages.length + 1 || !input.messages.every((message, index) => message === history[index])) return;
  const last = history.at(-1);
  if (last?.role === "assistant" && last.content.every((b) => b.type === "text" || b.type === "reasoning")) return last;
}
var original = Symbol.for("cordis.original");
function instance(service) {
  return service?.[original] ?? service;
}
function bindPresetServices(scope, attach) {
  const agents = scope.get("agents");
  const presets = scope.get("agentPresets");
  if (!agents || !presets) return;
  const bindings = /* @__PURE__ */ new Map();
  const mounted = /* @__PURE__ */ new Map();
  function release2(agent) {
    const engine = bindings.get(agent);
    if (!engine) return;
    bindings.delete(agent);
    const entry = mounted.get(engine);
    if (--entry.users === 0) {
      mounted.delete(engine);
      entry.restore();
    }
  }
  const bind = (agent) => {
    const engine = instance(presets.serviceFor(agent, "compaction"));
    if (engine === bindings.get(agent)) return;
    release2(agent);
    if (typeof engine?.summarize !== "function") return;
    let entry = mounted.get(engine);
    if (!entry) {
      const pruner = instance(presets.serviceFor(agent, "toolResultPruner"));
      entry = { users: 0, restore: attach(engine, pruner) };
      mounted.set(engine, entry);
    }
    entry.users++;
    bindings.set(agent, engine);
  };
  scope.effect(() => () => {
    for (const entry of mounted.values()) entry.restore();
    mounted.clear();
    bindings.clear();
  }, "codex-ws: release preset compaction services");
  scope.on("agent/created", ({ agent }) => bind(agent));
  scope.on("agent/disposed", ({ agent }) => release2(agent));
  scope.on("agent-preset/selected", (id) => {
    const agent = agents.get(id);
    if (agent) bind(agent);
  });
  for (const agent of agents.list()) bind(agent);
}
function registerCompaction(ctx, state, runtime, projection, clientFor) {
  const { routes, preferences, persistent, compacting } = state;
  const prepared = registerAsyncCompaction(ctx, state, projection, clientFor);
  function selected(provider, session, owner) {
    if (!provider) return;
    const prefs = preferences(provider);
    if (!prefs.enabled || !prefs.remoteCompact) return;
    const step = pending.getStore();
    const current = (step?.id === session.id ? step?.provider : void 0) ?? owner?.model?.current()?.provider ?? (session.id ? ctx.get("agents")?.get(session.id)?.model?.current()?.provider : void 0) ?? owner?.options?.provider;
    if (current && current !== provider) return;
    return routes().find((candidate) => candidate.provider === provider);
  }
  const pending = new AsyncLocalStorage();
  const plans = new AsyncLocalStorage();
  ctx.on("agent/pre-step", ({ agent, step, messages, modelSelection }, next) => {
    const prior = agent.session?.requestHeader?.()?.config.provider;
    if (!prior) return next();
    const prefs = preferences(prior);
    if (!prefs.enabled || !prefs.remoteCompact) return next();
    const provider = modelSelection?.provider ?? agent.model?.current()?.provider;
    return pending.run({ id: agent.session?.id, provider, step, messages }, next);
  }, { prepend: true });
  ctx.effect(() => () => {
    pending.disable();
    plans.disable();
  }, "codex-ws: release compaction scopes");
  const mounted = /* @__PURE__ */ new WeakSet();
  registerPostTurn(ctx, state, (agent, id, signal, turnKey2) => {
    const service = ctx.get("agentPresets")?.serviceFor(agent, "compaction") ?? ctx.get("compaction");
    const engine = instance(service);
    const compactNow = service?.compactNow;
    if (engine && compactNow && mounted.has(engine)) {
      return plans.run({ id, plan: { phase: "post_turn" }, turnKey: turnKey2 }, () => compactNow.call(service, agent, signal));
    }
  });
  function wrapEngine(service) {
    const restore = wrapSummary(service);
    mounted.add(service);
    const restoreSummary = () => {
      mounted.delete(service);
      restore();
    };
    const { compactIfNeeded, compactRegion, compactPressure } = service;
    if (typeof compactIfNeeded !== "function" || typeof compactRegion !== "function") return restoreSummary;
    const restoreTrigger = decorate(service, "compactIfNeeded", function(owner, trigger, signal) {
      const { session } = owner;
      const native = () => compactIfNeeded.call(this, owner, trigger, signal);
      if (!session.id || !selected(session.requestHeader()?.config.provider, session, owner)) return native();
      signal.throwIfAborted();
      const meter = ctx.get("tokenMeter");
      const capacity = meter?.contextPressure?.(session).contextWindow;
      if (!meter || !capacity) return native();
      const step = pending.getStore();
      const range = pressureRange(
        session,
        meter.measure(session),
        capacity,
        trigger === "context-overflow",
        step?.id === session.id ? step : void 0
      );
      if (range === void 0) return native();
      if (range === null) return Promise.resolve(null);
      const end = prepared.prefixEnd(session, range.start, range.end);
      return plans.run({ id: session.id, plan: range.plan }, () => compactRegion.call(this, range.start, end, owner, signal));
    });
    const restoreSwitch = typeof compactPressure === "function" ? decorate(
      service,
      "compactPressure",
      async function(owner, header, signal, switching) {
        const native = () => compactPressure.call(this, owner, header, signal, switching);
        const { session } = owner;
        const previous = session.requestHeader()?.config;
        const { provider, model } = header.config;
        if (!switching || !session.id || !previous || provider !== previous.provider || !selected(provider, session, owner)) return native();
        const meter = ctx.get("tokenMeter");
        const capacity = meter?.contextPressure?.(session).contextWindow;
        if (!meter || !capacity) return native();
        const seq = session.seq;
        const target = (await ctx.llm.resolveModelInfo(provider, model, signal)).context?.contextWindow;
        signal.throwIfAborted();
        if (session.seq !== seq) throw Error("切换模型期间会话已变化，保留原窗口");
        if (!target) return native();
        const step = pending.getStore();
        const price = meter.measure(session, header);
        const range = pressureRange(
          session,
          price,
          capacity,
          false,
          step?.id === session.id ? step : { step: 1, messages: [] },
          target
        );
        if (range === void 0) return native();
        if (range === null) {
          if (price.totalTokens >= target) throw Error("目标模型窗口不足，当前历史没有完整的可压缩区间");
          return null;
        }
        return plans.run({ id: session.id, plan: range.plan }, () => compactRegion.call(this, range.start, range.end, owner, signal));
      }
    ) : void 0;
    return () => {
      restoreSwitch?.();
      restoreTrigger();
      restoreSummary();
    };
  }
  function wrapSummary(service) {
    const native = service.summarize;
    return decorate(service, "summarize", async function(input, owner, abort) {
      const { session } = owner;
      const config = session.requestHeader()?.config;
      const { provider, model } = config ?? owner.options;
      const route = selected(provider, session, owner);
      const scope = plans.getStore();
      const postTurn = scope?.id === session.id && scope?.plan.phase === "post_turn";
      if (postTurn && (!route || !preferences(route.provider).postTurnCompactPercent)) throw Error("轮末自动压缩已取消");
      if (!route) return native.call(this, input, owner, abort);
      if (!model) throw Error("Codex 远程压缩缺少模型配置");
      const { signal, turnKey: turnKey2 } = clientFor(session.id, abort);
      signal.throwIfAborted();
      const start = session.eventAt(session.seq - 1);
      const id = start?.type === "compaction/start" ? start.data.sourceCommandId ?? start.data.compactionId : void 0;
      const idleStart = start?.type === "compaction/start" && start.data.turn === null;
      const manual = idleStart && !postTurn;
      const answer = idleStart ? retainedAnswer(session, input) : void 0;
      const finish = session.id && id ? compacting(session.id, route.provider, id) : void 0;
      try {
        const { settings } = await whileActive(runtime(route, preferences(route.provider), persistent(route, session.id, model), model), signal);
        signal.throwIfAborted();
        const candidate = await prepared.take(session, route, model, settings, input, signal, postTurn);
        if (candidate) return candidate;
        signal.throwIfAborted();
        const options = {
          provider: route.provider,
          model,
          sessionId: session.id,
          signal,
          purpose: "compaction",
          messages: [...input.messages],
          tools: input.tools && [...input.tools],
          reasoningEffort: config?.reasoningEffort,
          maxTokens: config?.maxTokens,
          temperature: config?.temperature
        };
        const plan = idleStart ? {
          phase: postTurn ? "post_turn" : "standalone_turn",
          selectionTokens: manualSelectionTokens(session, input.messages, ctx.get("tokenMeter")?.measure(session))
        } : scope && scope.id === session.id ? scope.plan : { phase: "pre_turn" };
        const routeTurnKey = manual ? void 0 : postTurn ? scope?.turnKey ?? turnKey2 : turnKey2;
        return await whileActive(remoteSummary(
          settings,
          options,
          projection(route, model, signal),
          answer,
          routeTurnKey,
          plan
        ), signal);
      } finally {
        finish?.();
      }
    });
  }
  function wrapPruner(pruner) {
    const native = pruner.pruneSession;
    return decorate(pruner, "pruneSession", function(session) {
      if (selected(session.requestHeader()?.config.provider, session)) return { pruned: [], charsRemoved: 0 };
      return native.call(this, session);
    });
  }
  ctx.inject?.(["compaction"], (scope) => {
    const engine = instance(scope.get("compaction"));
    if (typeof engine?.summarize !== "function") return;
    scope.effect(() => wrapEngine(engine), "codex-ws: route host compaction");
    scope.inject?.(["toolResultPruner"], (child) => {
      const pruner = instance(child.get("toolResultPruner"));
      if (typeof pruner?.pruneSession !== "function") return;
      child.effect(() => wrapPruner(pruner), "codex-ws: keep remote tool history intact");
    });
  });
  ctx.inject?.(["agents", "agentPresets"], (scope) => {
    bindPresetServices(scope, (engine, pruner) => {
      const restore = wrapEngine(engine);
      const restorePruner = typeof pruner?.pruneSession === "function" ? wrapPruner(pruner) : void 0;
      return () => {
        restorePruner?.();
        restore();
      };
    });
  });
  return prepared.start;
}

// src/features/video.ts
import { createHash as createHash5, randomUUID as randomUUID4 } from "node:crypto";
import { Readable } from "node:stream";
var lifetime = 86400;
async function upload(read, ref, settings, abort) {
  const mime = videoType(ref.name);
  if (!mime || !Number.isSafeInteger(ref.bytes) || ref.bytes <= 0 || ref.bytes > VIDEO_MAX_BYTES) {
    throw Error(`视频须为非空文件（${videoFormats}），且不超过 512 MB。`);
  }
  const extension = ref.name.slice(ref.name.lastIndexOf(".") + 1).toLowerCase();
  const timeout = AbortSignal.timeout(settings.streamIdleTimeoutMs);
  const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
  const boundary = `dsh-${randomUUID4()}`;
  const field = (name2, value) => `--${boundary}\r
Content-Disposition: form-data; name="${name2}"\r
\r
${value}\r
`;
  const head = Buffer.from(field("purpose", "user_data") + field("expires_after[anchor]", "created_at") + field("expires_after[seconds]", String(lifetime)) + `--${boundary}\r
Content-Disposition: form-data; name="file"; filename="video.${extension}"\r
Content-Type: ${mime}\r
\r
`);
  const tail = Buffer.from(`\r
--${boundary}--\r
`);
  async function* body() {
    yield head;
    let count2 = 0;
    for await (const chunk of read(ref, signal)) {
      signal.throwIfAborted();
      count2 += chunk.byteLength;
      if (count2 > ref.bytes) throw Error("视频附件长度不一致");
      yield chunk;
    }
    if (count2 !== ref.bytes) throw Error("视频附件不完整");
    yield tail;
  }
  signal.throwIfAborted();
  const request = {
    method: "POST",
    redirect: "error",
    duplex: "half",
    signal,
    headers: {
      ...providerHeaders(),
      originator: "dsh-codex-ws",
      authorization: `Bearer ${settings.apiKey}`,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(head.byteLength + ref.bytes + tail.byteLength)
    },
    body: Readable.toWeb(Readable.from(body(), { objectMode: false, signal }), { strategy: { highWaterMark: 1 } })
  };
  const response = await fetch(new URL("files", settings.sseUrl), request);
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(`视频上传失败（HTTP ${response.status}）：当前渠道的 Files 接口未接受上传。`);
  }
  const file = record(await response.json());
  if (!validId(file.id)) throw Error("视频上传失败：Files 接口未返回文件 ID。");
  const expires = Date.now() + lifetime * 1e3;
  return { id: file.id, expires: typeof file.expires_at === "number" ? Math.min(file.expires_at * 1e3, expires) : expires };
}
function createVideoStore(read) {
  const cache = /* @__PURE__ */ new Map();
  return async (ref, settings, provider, session, signal) => {
    const key = createHash5("sha256").update(JSON.stringify([
      provider,
      session,
      settings.source,
      settings.sseUrl,
      settings.apiKey,
      ref.attachmentId,
      videoType(ref.name)
    ])).digest("hex");
    signal?.throwIfAborted();
    let saved = cache.get(key);
    if (!saved || saved.expires <= Date.now() + 6e4) {
      saved = await upload(read, ref, settings, signal);
      signal?.throwIfAborted();
    }
    cache.delete(key);
    cache.set(key, saved);
    if (cache.size > 128) cache.delete(cache.keys().next().value ?? "");
    return { type: "input_video_reference", execution: "server", file_id: saved.id };
  };
}

// src/host/video-playback.ts
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
function video(value) {
  const { attachmentId, bytes, name: name2 } = record(value);
  return validId(attachmentId) && validId(name2) && !!videoType(name2) && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0;
}
function indexFor(cache, session) {
  const index = cache.get(session) ?? { offset: 0, messages: /* @__PURE__ */ new Map() };
  if (index.offset !== session.seq) {
    for (const entry of session.snapshotEvents(index.offset)) {
      const { type, data } = record(entry);
      const inserted = record(data).inserted;
      const messages = type === "user/message" ? [data] : type === "agent/inbox/spliced" && Array.isArray(inserted) ? inserted : [];
      for (const message of messages) {
        const { id, content, role } = record(message);
        if (role !== "user" || !validId(id) || !Array.isArray(content)) continue;
        const files = [];
        for (const block of content) {
          const { type: type2, attachment } = record(block);
          if (type2 === "file" && video(attachment)) files.push(attachment);
        }
        if (files.length) {
          index.messages.set(id, files);
          const rpc = record(record(message).source).rpcId;
          if (validId(rpc)) index.messages.set("request:" + rpc, files);
        }
      }
    }
    index.offset = session.seq;
    cache.set(session, index);
  }
  return index;
}
function byteRange(header, size) {
  if (header === void 0) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || !match[1] && !match[2]) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (Number.isSafeInteger(start) && start <= end) return { start, end };
}
function registerVideoPlayback(ctx, signal, enabled) {
  const cache = /* @__PURE__ */ new WeakMap();
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    auth: "required",
    path: "/codex-ws/video",
    async handler(req, res) {
      const reject = (code) => {
        res.statusCode = code;
        res.end();
      };
      const rejection = ctx.connection?.requestRejection?.(req);
      if (rejection !== void 0) return reject(rejection);
      if (req.method !== "GET" && req.method !== "HEAD") return reject(405);
      const query = new URLSearchParams(req.url?.split("?")[1]);
      const id = query.get("sessionId"), message = query.get("message"), index = Number(query.get("index"));
      if (!validId(id) || !validId(message) || !Number.isSafeInteger(index) || index < 0) return reject(400);
      try {
        const agent = ctx.get("agents")?.get(id);
        const session = agent?.session, current = agent?.model?.current();
        if (!session || !current || !enabled(current.provider)) return reject(404);
        const ref = indexFor(cache, session).messages.get(message)?.[index];
        if (!ref) return reject(404);
        const path = ctx.get("attachments")?.fileHostPath?.(ref);
        const mime = videoType(ref.name);
        if (!path || !mime) return reject(404);
        res.setHeader("cache-control", "private, no-store");
        res.setHeader("x-content-type-options", "nosniff");
        res.setHeader("content-security-policy", "sandbox; default-src 'none'");
        res.setHeader("content-type", mime);
        res.setHeader("accept-ranges", "bytes");
        const part = byteRange(req.headers.range, ref.bytes);
        if (!part) {
          res.setHeader("content-range", `bytes */${ref.bytes}`);
          return reject(416);
        }
        if (req.headers.range) {
          res.statusCode = 206;
          res.setHeader("content-range", `bytes ${part.start}-${part.end}/${ref.bytes}`);
        }
        res.setHeader("content-length", String(part.end - part.start + 1));
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        await pipeline(createReadStream(path, part), res, { signal });
      } catch {
        if (!res.headersSent && !res.destroyed) reject(404);
        else res.destroy();
      }
    }
  }), "codex-ws: authenticated session video playback");
}

// src/host/prewarm.ts
function developerPrefix(assembly) {
  if (assembly.systemUpdates) {
    const updates = assembly.systemUpdates(false);
    if (updates.length !== 1 || updates[0].message.role !== "system") return;
    return systemText(updates[0].message.content);
  }
  return assembly.sections.map(({ text: text2, interpolate }) => interpolate === false ? text2 : text2.replace(/\{\{([^{}]*)\}\}/g, (_, name2) => {
    const value = assembly.variables[name2];
    if (!/^[a-z][a-z0-9_]*$/.test(name2) || !Object.hasOwn(assembly.variables, name2) || typeof value !== "string") {
      throw new Error("Unresolved startup prompt variable");
    }
    return value;
  })).filter(Boolean).join("\n\n");
}
async function prepareStartup(ctx, config, state, runtime, agent, signal) {
  const { session } = agent;
  const sessionId = session?.id;
  if (record(config).prewarm === false || !sessionId || session.requestHeader?.()) return;
  const selection = agent.model?.current();
  if (!selection) return;
  const { provider, model } = selection;
  const prefs = state.preferences(provider);
  if (!prefs.enabled || prefs.transport !== "auto") return;
  const route = state.routes().find((candidate) => candidate.provider === provider);
  const prompt = ctx.get?.("systemPrompt");
  if (!route || !prompt || route.profile.cacheRetention === "none") return;
  const idle = () => {
    const current = agent.model?.current();
    return !signal.aborted && agent.status === "idle" && !agent.inbox?.nextTurn.length && !agent.inbox?.nextStep.length && !session.requestHeader?.() && current?.provider === provider && current.model === model && current.reasoningEffort === selection.reasoningEffort && samePreferences(state.preferences(provider), prefs, model) && !state.persistent(route, sessionId, model);
  };
  if (!idle()) return;
  const assemble = async () => {
    const toolSet = await ctx.get("tools")?.resolve?.({ agent, modelSelection: selection, signal });
    try {
      if (!idle()) return;
      return await prompt.assemble({ agent, session, scope: agent, modelSelection: selection, signal, toolSet });
    } finally {
      toolSet?.dispose();
    }
  };
  const maxTokens = agent.options?.maxTokens;
  const [assembly, prepared, { settings, transport }] = await Promise.all([
    assemble(),
    ctx.llm.prepareCall({ ...selection, ...maxTokens === void 0 ? {} : { maxTokens } }, signal),
    runtime(route, prefs, false, model)
  ]);
  if (!assembly || !idle() || settings.configurationError) return;
  const system = developerPrefix(assembly);
  if (!system) return;
  const tools = assembly.tools.map((tool) => {
    if (tool?.deferLoading !== true) return tool;
    const { deferLoading: _deferLoading, ...rest } = tool;
    return rest;
  });
  const request = buildCreateBody(
    settings,
    { ...prepared.config, sessionId, system, messages: [], tools },
    { transport, profile: route.profile }
  );
  await prewarmSession(settings, { ...request, provider, sessionId, signal }, idle);
}

// src/host/steer.ts
function plain(value) {
  const { role, source, content, id } = record(value);
  if (role !== "user" || record(source).kind !== "user" || !validId(id) || !Array.isArray(content) || !content.every((block) => record(block).type === "text" && typeof record(block).text === "string")) return;
  const text2 = content.map((block) => block.text).join("");
  if (text2.trim()) return { id, text: text2 };
}
function identity2(value) {
  const input = plain(value);
  if (!input) return;
  const requestId = record(record(value).source).rpcId;
  return { ...input, ...validId(requestId) ? { requestId } : {} };
}
function registerSteering(ctx, state) {
  const active = /* @__PURE__ */ new WeakMap();
  const committed = /* @__PURE__ */ new WeakMap();
  const status = state.steering;
  ctx.on("session/event", (session, event) => {
    const sessionId = session.id;
    if (event.type === "model/selection" && sessionId) status?.reset(sessionId);
    if (event.type !== "agent/inbox/spliced") return;
    const { target, inserted, removedCount } = record(event.data);
    if (target === "next-step") active.get(session)?.();
    if (!sessionId || !Array.isArray(inserted)) return;
    for (const message of inserted) {
      const input = identity2(message);
      if (input && (target === "next-turn" || removedCount || !status?.get(sessionId, input.id))) {
        status?.item(sessionId, { messageId: input.id, requestId: input.requestId, kind: "fallback" });
      }
    }
  });
  return (options, prefs) => {
    const { sessionId, provider, model, signal } = options;
    if (!prefs.enabled || !prefs.steering || prefs.transport === "sse" || options.purpose || !sessionId) return;
    const agent = ctx.get("agents")?.get(sessionId), session = agent?.session, inbox = agent?.inbox;
    if (!agent || !session?.append || !inbox?.remove) return;
    const owner = {};
    let inFlight;
    let offered;
    let refused = false;
    const current = () => {
      const selected = agent.model?.current();
      const channel2 = state.preferences(provider);
      return !signal?.aborted && agent.status === "running" && agent.session === session && ctx.get("agents")?.get(sessionId) === agent && channel2.enabled && channel2.steering && channel2.transport === prefs.transport && selected?.provider === provider && selected.model === model;
    };
    return {
      contains: (id, text2) => options.messages.some((message) => message.id === id && plain(message)?.text === text2),
      notice({ kind, messageId }) {
        const input = offered?.id === messageId ? offered : inFlight?.id === messageId ? inFlight : void 0;
        if (!input) return;
        if (kind === "sent") inFlight = input;
        else if (inFlight?.id === messageId) inFlight = void 0;
        if (kind === "fallback") refused = true;
        status?.item(sessionId, { messageId, requestId: input.requestId, kind: kind === "fallback" ? "fallback" : "realtime" }, owner);
        if (kind !== "delivered") status?.ready(sessionId, owner, false);
      },
      listen(offer) {
        if (active.has(session) || !current()) return () => {
        };
        refused = false;
        const check = () => {
          if (!current() || refused || inFlight) {
            status?.ready(sessionId, owner, false);
            return;
          }
          const message = inbox.nextStep[0], input = identity2(message);
          if (!input || committed.get(session)?.has(input.id)) {
            status?.ready(sessionId, owner, inbox.nextStep.length === 0);
            return;
          }
          const submission = { id: input.id, text: input.text, commit() {
            const pending = plain(inbox.nextStep.find((item) => record(item).id === input.id));
            if (pending?.text !== input.text || signal?.aborted || agent.session !== session || ctx.get("agents")?.get(sessionId) !== agent) return false;
            const seen = committed.get(session) ?? /* @__PURE__ */ new Set();
            if (!seen.has(input.id)) {
              session.append("user/message", message, { surfaceOp: "append" });
              seen.add(input.id);
              if (seen.size > 64) seen.delete(seen.values().next().value ?? "");
              committed.set(session, seen);
            }
            return inbox.remove(input.id);
          } };
          offered = input;
          offer(submission);
        };
        active.set(session, check);
        status?.begin(sessionId, provider, owner, inbox.nextStep.length === 0);
        check();
        return () => {
          if (active.get(session) !== check) return;
          active.delete(session);
          status?.ready(sessionId, owner, false);
        };
      }
    };
  };
}

// src/index.ts
var name = "codex-ws";
var inject = ["llm", "webServer", "connection", "settings"];
function apply(ctx, config) {
  const root = Reflect.get(ctx, Symbol.for("cordis.root")) ?? ("root" in ctx ? ctx.root : void 0);
  const sockets = mountSocketPool(root && typeof root === "object" ? root : void 0);
  const lifetime2 = new AbortController();
  ctx.effect(() => () => {
    lifetime2.abort();
    sockets.dispose();
  }, "codex-ws: abort streams and release conversation sockets");
  const { eligibleRoutes, runtime, resetStandardResponses } = createRuntime(ctx, config, sockets.pool);
  registerVideoPlayback(ctx, lifetime2.signal, (provider) => preferences(provider).enabled && routes().some((r) => r.provider === provider));
  const state = registerStateRoute(ctx, config, eligibleRoutes, sockets.pool);
  ctx.effect(() => state.onChange((provider, previous, next, model) => {
    if (model && modelSettings(previous, model).responsesLite !== modelSettings(next, model).responsesLite) {
      resetStandardResponses(provider, model);
    }
  }), "codex-ws: reset fallback when Responses Lite changes");
  const { routes, preferences, observe } = state;
  const clientFor = bindClients(
    ctx,
    sockets.pool,
    lifetime2.signal,
    state.resetSession,
    (agent, signal) => prepareStartup(ctx, config, state, runtime, agent, signal)
  );
  const fileReadPath = (attachment) => {
    if (attachment === null || typeof attachment !== "object") return void 0;
    try {
      const resolved = ctx.llm.fileReadPath?.(attachment);
      return typeof resolved === "string" ? resolved : void 0;
    } catch {
      return void 0;
    }
  };
  const videos = createVideoStore((ref, signal) => {
    const store = ctx.get("attachments");
    if (!store?.readFileStream) throw Error("DSH video attachment service is unavailable");
    return store.readFileStream(ref, signal);
  });
  const projection = (route, model, signal) => ({
    resolvePath: fileReadPath,
    modelInfo: () => ctx.llm.resolveModelInfo(route.provider, model, signal),
    profile: route.profile,
    imageLimits: () => route.profile,
    readVideo: allowsVideo(preferences(route.provider), model) ? videos : void 0,
    readImage: (ref) => {
      const store = ctx.get("attachments");
      if (!store?.readImageRequest) throw new Error("DSH image attachment service is unavailable");
      return store.readImageRequest(ref, ctx.llm.imageRequestTarget(route.provider, model, ref), signal);
    }
  });
  const prepare = registerCompaction(ctx, state, runtime, projection, clientFor);
  const steering = registerSteering(ctx, state);
  ctx.on("llm/stream", (original2, next) => {
    const { provider, model } = original2;
    const settings = preferences(provider);
    if (!settings.enabled) return next();
    const route = routes().find((candidate) => candidate.provider === provider);
    if (!route) return next();
    const session = original2.sessionId && ctx.get?.("agents")?.get(original2.sessionId)?.session;
    const auxiliary = session && "toolHistory" in session && !("toolHistory" in original2) && !original2.purpose;
    const options = auxiliary ? { ...original2, purpose: "codex-auxiliary" } : original2;
    const { signal, turnKey: turnKey2 } = clientFor(options.sessionId, options.signal);
    const persistent = !options.purpose && state.persistent(route, options.sessionId, model);
    return interceptedStream(
      { ...options, signal },
      () => runtime(route, settings, persistent, model),
      projection(route, model, signal),
      observe(options),
      !options.purpose && options.sessionId ? state.video(options.sessionId, provider, model) : void 0,
      turnKey2,
      settings.remoteCompact && settings.asyncCompact && !options.purpose ? (config2, pin) => prepare(options, route, settings, config2, pin) : void 0,
      steering({ ...options, signal }, settings),
      options.signal
    );
  });
}
export {
  Config,
  apply,
  inject,
  name
};
/* @deepseek-ai/dsh-llm, @deepseek-ai/dsh-brand
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
