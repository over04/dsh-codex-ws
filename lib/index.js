// 由 npm run build 从 TypeScript 生成。

// src/shared/contracts.ts
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function record(value) {
  return isRecord(value) ? value : {};
}
var TRANSPORTS = ["websocket", "sse", "auto"];
function isTransport(value) {
  return TRANSPORTS.some((mode) => mode === value);
}
var GPT_MODEL = /(^|\/)gpt(?:-|\d|$)/i;
function isGptModel(model) {
  return typeof model === "string" && GPT_MODEL.test(model);
}

// src/host/config.ts
import { readFileSync } from "node:fs";
var SCHEMA = {
  uid: 62,
  refs: {
    2: {
      type: "string",
      meta: {
        default: "",
        description: "接口地址。默认与 Key 一起继承 DSH 当前所选渠道。显式覆盖时须同时提供本插件的 Key（或环境变量引用），不会混用 DSH 凭据。请求访问 <baseURL>/responses。"
      }
    },
    5: {
      type: "string",
      meta: {
        role: "secret",
        default: "",
        description: "Bearer API Key。默认沿用 DSH 当前所选渠道；显式覆盖须同时填写 baseURL。覆盖模式下可通过 envFile / apiKeyEnv 提供 Key。Key 仅在 Host 使用。"
      }
    },
    7: { type: "string", meta: { default: "", description: "显式覆盖 Key 的环境变量名；留空不自动读取 OPENAI_API_KEY。使用 envFile 时留空默认读取其中的 OPENAI_API_KEY。" } },
    9: { type: "string", meta: { default: "", description: "可选的 .env 文件绝对路径（KEY=VALUE，每行一条）。" } },
    11: {
      type: "string",
      meta: {
        default: "websocket",
        description: "默认传输模式：websocket（WS 模式）/ sse（流式，Fast 关闭时走当前渠道原有适配器）/ auto（WS 优先，连接失败自动回退流式）。输入框旁的切换按钮会覆盖该默认值。"
      }
    },
    15: {
      type: "string",
      meta: { default: "", description: "GPT-6 文本冗长度（low / medium / high），留空使用接口默认。" }
    },
    17: {
      type: "number",
      meta: {
        min: 1e4,
        max: 2147483647,
        default: 6e5,
        description: "两条流式事件之间允许的最大间隔（毫秒），超时按失败处理。"
      }
    },
    19: {
      type: "number",
      meta: { min: 1e3, max: 12e4, default: 15e3, description: "WebSocket 连接超时（毫秒）。" }
    },
    62: {
      type: "object",
      meta: { default: {} },
      dict: {
        baseURL: 2,
        apiKey: 5,
        apiKeyEnv: 7,
        envFile: 9,
        transport: 11,
        verbosity: 15,
        streamIdleTimeoutMs: 17,
        connectTimeoutMs: 19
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
  return isTransport(value) ? value : "websocket";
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
  } else {
    try {
      const url = new URL(baseURL);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("invalid endpoint");
    } catch {
      configurationError = "codex-ws: baseURL must be an HTTP(S) URL without userinfo, query or fragment";
    }
  }
  const verbosity = text(cfg.verbosity).toLowerCase();
  return {
    configurationError,
    source: override ? "plugin" : "dsh",
    baseURL,
    sseUrl: baseURL.endsWith("/responses") ? baseURL : `${baseURL}/responses`,
    wsUrl: (baseURL.endsWith("/responses") ? baseURL : `${baseURL}/responses`).replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://"),
    apiKey,
    apiKeyEnv,
    transport: configuredTransport(config),
    verbosity: ["low", "medium", "high"].includes(verbosity) ? verbosity : "",
    streamIdleTimeoutMs: clampInt(cfg.streamIdleTimeoutMs, 6e5, 1e4, 2147483647),
    connectTimeoutMs: clampInt(cfg.connectTimeoutMs, 15e3, 1e3, 12e4)
  };
}

// src/host/providers.ts
function supportedRoute(entry, profile, registered) {
  if (!registered || !isRecord(profile)) return false;
  if (entry?.provider === "openai") return true;
  if (entry?.provider === "openai-codex" || entry?.settingsNs !== "llm-pi-ai") return false;
  if (!Array.isArray(entry.settingsPath) || entry.settingsPath[0] !== "providers" || entry.settingsPath.length !== 2 || entry.settingsPath[1] !== entry.provider) return false;
  if (entry.nativeAuth?.oauth === true || profile.api !== "openai-responses" && profile.api !== "openai-completions") return false;
  if (typeof profile.apiKeyEnv !== "string" || profile.apiKeyEnv.trim().length === 0) return false;
  return Object.keys(record(profile.headers)).length === 0;
}
function eligibleProviderRoutes(entries, registeredProviders, profileAt) {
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
    if (!supportedRoute(entry, profile, registered.has(entry.provider))) return [];
    return [{ provider: entry.provider, entry }];
  });
}
function eligibleRequest(routes, options) {
  const route = (Array.isArray(routes) ? routes : []).find((candidate) => candidate.provider === options?.provider);
  if (route === void 0) return void 0;
  if (route.provider !== "openai" && !isGptModel(options?.model)) return void 0;
  return route;
}

// src/host/runtime.ts
function createRuntime(ctx, config, state) {
  const routeProfile = (entry, namespaces = ctx.settings?.describe({ redactSecrets: true })) => {
    let value = namespaces?.find((candidate) => candidate.ns === entry?.settingsNs)?.value;
    for (const key of entry?.settingsPath ?? []) value = record(value)[key];
    return record(value);
  };
  const eligibleRoutes = () => {
    try {
      const registered = ctx.llm.listProviders();
      const namespaces = ctx.settings?.describe({ redactSecrets: true }) ?? [];
      const routes = typeof ctx.llm.listConfigurableProviders === "function" ? eligibleProviderRoutes(
        ctx.llm.listConfigurableProviders(),
        registered,
        (entry) => routeProfile(entry, namespaces)
      ) : [];
      if (!routes.some((route) => route.provider === TARGET_PROVIDER) && (registered.some((provider) => provider.id === TARGET_PROVIDER) || hasOverride(config))) {
        routes.unshift({ provider: TARGET_PROVIDER, entry: void 0 });
      }
      return routes;
    } catch {
      return [{ provider: TARGET_PROVIDER, entry: void 0 }];
    }
  };
  const inheritedProvider = async (route) => {
    try {
      const entry = route?.entry ?? ctx.llm.listConfigurableProviders?.().find((provider) => provider.provider === TARGET_PROVIDER);
      if (!entry) return {};
      let profile = {};
      try {
        profile = routeProfile(entry);
      } catch {
      }
      const baseURL = typeof profile.baseURL === "string" ? profile.baseURL.trim() : "";
      const reference = typeof profile.apiKeyEnv === "string" ? profile.apiKeyEnv.trim() : "";
      let apiKey = "";
      if (reference) {
        let credentials;
        try {
          credentials = typeof ctx.get === "function" ? ctx.get("credentials") : void 0;
        } catch {
        }
        try {
          const resolved = credentials === void 0 ? void 0 : await credentials.resolve?.(reference);
          if (typeof resolved?.value === "string") apiKey = resolved.value.trim();
        } catch {
        }
        if (apiKey.length === 0) {
          let ambient;
          try {
            const environment = typeof ctx.get === "function" ? ctx.get("launchEnvironment") : void 0;
            ambient = environment?.get?.(reference)?.value;
          } catch {
          }
          apiKey = (typeof ambient === "string" ? ambient : process.env[reference] ?? "").trim();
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
  const runtimeSync = () => ({
    transport: state.transport ?? configuredTransport(config),
    fast: state.fast
  });
  const runtime = async (route) => {
    const providerId = route?.provider ?? TARGET_PROVIDER;
    const provider = hasOverride(config) ? {} : await inheritedProvider(route);
    const settings = { ...resolveSettings(config, provider, providerId), fast: state.fast };
    return { settings, transport: state.transport ?? settings.transport };
  };
  const publicState = async () => {
    const routes = eligibleRoutes();
    const providers = await Promise.all(routes.map(async (route) => {
      const { settings } = await runtime(route);
      return {
        provider: route.provider,
        endpoint: { baseURL: settings.baseURL, hasKey: settings.apiKey.length > 0 }
      };
    }));
    const defaultRoute = providers.find((route) => route.provider === TARGET_PROVIDER) ?? providers[0];
    let endpoint = defaultRoute?.endpoint;
    if (!endpoint) {
      const { settings } = await runtime();
      endpoint = { baseURL: settings.baseURL, hasKey: settings.apiKey.length > 0 };
    }
    const { transport } = runtimeSync();
    let providerAvailable = true;
    try {
      providerAvailable = ctx.llm.listProviders().some((provider) => provider.id === TARGET_PROVIDER);
    } catch {
    }
    let defaultProvider = null;
    let defaultModel = null;
    try {
      const selection = ctx.get("agentDefaultModel")?.currentSelection();
      if (typeof selection?.provider === "string") defaultProvider = selection.provider;
      if (typeof selection?.model === "string") defaultModel = selection.model;
    } catch {
    }
    return {
      provider: TARGET_PROVIDER,
      transport,
      fast: state.fast,
      endpoint,
      providerAvailable,
      defaultProvider,
      defaultModel,
      providers
    };
  };
  return { eligibleRoutes, routeProfile, runtimeSync, runtime, publicState };
}

// src/host/state.ts
import { readFileSync as readFileSync2, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// src/features/continuation.ts
import { createHash } from "node:crypto";
function canonical(value) {
  const wire = JSON.parse(JSON.stringify(value));
  const sort = (v) => Array.isArray(v) ? v.map(sort) : isRecord(v) ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort(v[key])])) : v;
  return JSON.stringify(sort(wire));
}
function poolKey(settings, sessionId) {
  return createHash("sha256").update(JSON.stringify([settings.wsUrl, settings.apiKey, sessionId ?? null])).digest("hex");
}
function configFingerprint(body) {
  const { input, ...config } = body;
  return fingerprint(config);
}
var fingerprint = (value) => createHash("sha256").update(canonical(value)).digest("hex");
function projectCompletedOutput(response) {
  if (!isRecord(response) || !Array.isArray(response.output)) return null;
  let text2 = "";
  const calls = [];
  for (const item of response.output) {
    if (!isRecord(item)) return null;
    if (item.type === "reasoning") continue;
    if (item.type === "message") {
      if (item.role !== "assistant" || !Array.isArray(item.content)) return null;
      for (const part of item.content) {
        if (!isRecord(part) || part.type !== "output_text" || typeof part.text !== "string") return null;
        text2 += part.text;
      }
    } else if (item.type === "function_call") {
      if (typeof item.call_id !== "string" || typeof item.name !== "string" || typeof item.arguments !== "string") return null;
      calls.push({ type: "function_call", call_id: item.call_id, name: item.name, arguments: item.arguments });
    } else return null;
  }
  const result = text2 ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: text2 }] }] : [];
  return [...result, ...calls];
}
function commitContinuation(body, response, sessionId) {
  if (!sessionId || !isRecord(response) || typeof response.id !== "string" || !response.id || !Array.isArray(body.input)) return null;
  const output = projectCompletedOutput(response);
  if (output === null || output.length === 0) return null;
  return {
    sessionId,
    responseId: response.id,
    fingerprint: configFingerprint(body),
    prefix: [...body.input, ...output].map(fingerprint)
  };
}
function continuationBody(body, state, sessionId) {
  if (!sessionId || state?.sessionId !== sessionId || !Array.isArray(body.input) || body.input.length <= state.prefix.length || configFingerprint(body) !== state.fingerprint) return body;
  if (!state.prefix.every((item, i) => fingerprint(body.input[i]) === item)) return body;
  return { ...body, previous_response_id: state.responseId, input: body.input.slice(state.prefix.length) };
}
function missingPreviousResponse(event) {
  const error = event?.type === "error" ? event.error ?? event : event?.type === "response.failed" ? record(event.response).error : null;
  if (!isRecord(error)) return false;
  return error.code === "previous_response_not_found" || error.code === "previous_response_id_not_found" || error.param === "previous_response_id" && /not found|does not exist|unknown|expired/i.test(String(error.message ?? ""));
}

// src/features/wire.ts
function parseEvent(text2) {
  const data = JSON.parse(text2);
  if (!isRecord(data) || typeof data.type !== "string") throw Error("missing Responses event type");
  return { ...data, type: data.type };
}

// src/features/transport.ts
var messageOf = (error) => error instanceof Error ? error.message : String(error);
var socketMessage = (event) => "message" in event ? String(event.message) : "network error";
var OPENAI_BETA_WEBSOCKETS = "responses_websockets=2026-02-06";
var IDLE_POOL_SIZE = 2;
var GLOBAL_IDLE_LIMIT = 32;
var IDLE_SOCKET_TTL_MS = 3 * 60 * 1e3;
var MAX_SOCKET_AGE_MS = 50 * 60 * 1e3;
var TransportError = class extends Error {
  phase;
  code;
  status;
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
function closeSocket(socket, reason = "done") {
  try {
    socket.close(1e3, reason);
  } catch {
  }
}
function reusable(entry) {
  return entry.socket.readyState === 1 && Date.now() - entry.createdAt < MAX_SOCKET_AGE_MS;
}
function requestHeaders(settings, requestId) {
  return {
    authorization: `Bearer ${settings.apiKey}`,
    "user-agent": "codex_cli_rs/0.69.0 (Mac OS X 15.0.0; arm64) DSH-codex-ws",
    originator: "codex_cli_rs",
    ...requestId ? { "session-id": requestId, "x-client-request-id": requestId } : {}
  };
}
var idle = /* @__PURE__ */ new Set();
var generation = 0;
function remove(entry, close = false) {
  idle.delete(entry);
  clearTimeout(entry.timer);
  entry.timer = void 0;
  if (close) {
    entry.continuation = null;
    closeSocket(entry.socket);
  }
}
function release(entry, keep) {
  if (!keep || entry.generation !== generation || !reusable(entry)) {
    remove(entry, true);
    return;
  }
  idle.add(entry);
  entry.timer = setTimeout(() => remove(entry, true), Math.min(IDLE_SOCKET_TTL_MS, MAX_SOCKET_AGE_MS - (Date.now() - entry.createdAt)));
  entry.timer.unref?.();
  const peers = [...idle].filter((other) => other.key === entry.key);
  for (const extra of peers.slice(0, -IDLE_POOL_SIZE)) remove(extra, true);
  for (const extra of [...idle].slice(0, -GLOBAL_IDLE_LIMIT)) remove(extra, true);
}
async function acquire(settings, request, fresh) {
  checkAbort(request.signal);
  const key = poolKey(settings, request.sessionId);
  if (!fresh) {
    for (const entry of [...idle].reverse()) {
      if (!reusable(entry)) {
        remove(entry, true);
        continue;
      }
      if (entry.key === key) {
        remove(entry);
        return entry;
      }
    }
  }
  const epoch = generation;
  const createdAt = Date.now();
  const socket = await connect(settings, request);
  return { key, socket, createdAt, generation: epoch, continuation: null };
}
function connect(settings, { requestId, signal }) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    let socket, timer, settled = false;
    const cleanup = () => {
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
    const onOpen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    };
    const onError = (event) => fail(new TransportError(`WebSocket connect failed: ${socketMessage(event)}`, { phase: "connect" }));
    const onClose = () => fail(new TransportError("WebSocket closed during connect", { phase: "connect" }));
    const onAbort = () => fail(new TransportError("Request was aborted", { code: "ABORTED" }));
    try {
      if (typeof WebSocket !== "function") throw new Error("WebSocket unavailable");
      socket = new WebSocket(settings.wsUrl, { headers: { ...requestHeaders(settings, requestId), "openai-beta": OPENAI_BETA_WEBSOCKETS } });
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
      fail(new TransportError(`WebSocket connect failed: ${messageOf(error)}`, { phase: "connect" }));
    }
  });
}
var TERMINAL_EVENTS = /* @__PURE__ */ new Set(["response.completed", "response.failed", "response.incomplete", "error"]);
function decodeText(data) {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  throw new Error("unsupported WebSocket message type");
}
async function* exchange(entry, settings, body, signal) {
  const socket = entry.socket;
  const queue = [];
  let failure, wake, timer;
  let terminalReceived = false;
  const notify = () => {
    const fn = wake;
    wake = null;
    fn?.();
  };
  const resetTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      failure = new TransportError("WebSocket idle timeout");
      notify();
    }, settings.streamIdleTimeoutMs);
  };
  const onMessage = (event) => {
    try {
      const data = parseEvent(decodeText(event.data));
      if (TERMINAL_EVENTS.has(data.type)) terminalReceived = true;
      queue.push(data);
      resetTimer();
      notify();
    } catch (error) {
      failure = new TransportError(`invalid WebSocket JSON: ${messageOf(error)}`);
      notify();
    }
  };
  const onError = (event) => {
    failure = new TransportError(`WebSocket error: ${socketMessage(event)}`);
    notify();
  };
  const onClose = () => {
    if (!terminalReceived) failure = new TransportError("WebSocket closed before response finished");
    notify();
  };
  const onAbort = () => {
    failure = new TransportError("Request was aborted", { code: "ABORTED" });
    notify();
  };
  socket.addEventListener("message", onMessage);
  socket.addEventListener("error", onError);
  socket.addEventListener("close", onClose);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    checkAbort(signal);
    resetTimer();
    socket.send(JSON.stringify({ ...body, type: "response.create" }));
    while (true) {
      checkAbort(signal);
      const event = queue.shift();
      if (event) {
        yield event;
        if (TERMINAL_EVENTS.has(event.type)) return;
      } else {
        if (failure) throw failure;
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    }
  } finally {
    clearTimeout(timer);
    socket.removeEventListener("message", onMessage);
    socket.removeEventListener("error", onError);
    socket.removeEventListener("close", onClose);
    signal?.removeEventListener("abort", onAbort);
  }
}
async function* websocketEvents(settings, request) {
  checkAbort(request.signal);
  const full = structuredClone(request.body);
  delete full.previous_response_id;
  let fresh = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const entry = await acquire(settings, request, fresh);
    const body = continuationBody(full, entry.continuation, request.sessionId);
    entry.continuation = null;
    let keep = false, retry = false, emittedOutput = false;
    const buffered = [];
    const announced = [];
    const finished = [];
    let consistent = true;
    try {
      for await (const event of exchange(entry, settings, body, request.signal)) {
        if (attempt === 0 && body.previous_response_id && !emittedOutput && missingPreviousResponse(event)) {
          retry = true;
          break;
        }
        const lifecycle = ["response.created", "response.in_progress", "rate_limits.updated"].includes(event.type);
        if (body.previous_response_id && !emittedOutput && lifecycle) {
          buffered.push(event);
          continue;
        }
        emittedOutput = true;
        if (event.type === "response.output_item.added") {
          if (event.output_index !== announced.length || !isRecord(event.item) || typeof event.item.id !== "string" || !event.item.id) consistent = false;
          else announced.push(event.item.id);
        } else if (event.type === "response.output_item.done") {
          const i = event.output_index;
          if (typeof i !== "number" || !isRecord(event.item) || !Number.isInteger(i) || i < 0 || i >= announced.length || finished[i] || announced[i] !== event.item.id) consistent = false;
          else finished[i] = event.item.type === "reasoning" ? { type: "reasoning" } : event.item;
        }
        for (const previous of buffered.splice(0)) yield previous;
        yield event;
        if (event.type === "response.completed") {
          checkAbort(request.signal);
          let response = record(event.response);
          if (Array.isArray(response.output) && response.output.length === 0 && consistent && announced.length && announced.every((_, i) => finished[i])) {
            response = { ...response, output: finished };
          }
          entry.continuation = commitContinuation(full, response, request.sessionId);
          keep = true;
        }
      }
    } finally {
      release(entry, keep && !request.signal?.aborted);
    }
    if (!retry) return;
    fresh = true;
  }
}
function closeIdleSockets() {
  generation++;
  for (const entry of [...idle]) remove(entry, true);
}
async function* sseEvents(settings, { body, requestId, signal }) {
  checkAbort(signal);
  const headers = {
    ...requestHeaders(settings, requestId),
    "openai-beta": "responses=experimental",
    accept: "text/event-stream",
    "content-type": "application/json"
  };
  const response = await fetch(settings.sseUrl, { method: "POST", headers, body: JSON.stringify({ ...body, stream: true }), signal });
  if (!response.ok) {
    const text2 = await response.text().catch(() => "");
    let message = `HTTP ${response.status}`;
    try {
      const reason = record(record(JSON.parse(text2)).error).message;
      if (typeof reason === "string") message = reason;
    } catch {
      if (text2.length > 0 && text2.length < 300) message = `${message}: ${text2}`;
    }
    const error = new TransportError(message, { phase: "connect", code: response.status });
    error.status = response.status;
    throw error;
  }
  if (!response.body) throw new TransportError("SSE response has no body", { phase: "stream" });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const onAbort = () => {
    void reader.cancel().catch(() => {
    });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const idleMs = settings.streamIdleTimeoutMs;
  try {
    while (true) {
      if (signal?.aborted) throw new TransportError("Request was aborted", { phase: "stream" });
      const read = reader.read();
      let result;
      if (idleMs > 0) {
        let timer;
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            void reader.cancel().catch(() => {
            });
            reject(new TransportError(`SSE idle timeout after ${idleMs}ms`, { phase: "stream" }));
          }, idleMs);
        });
        try {
          result = await Promise.race([read, timeout]);
        } finally {
          clearTimeout(timer);
        }
      } else {
        result = await read;
      }
      buffer += result.done ? decoder.decode() : decoder.decode(result.value, { stream: true }).replace(/\r\n/g, "\n");
      if (result.done && buffer.trim()) buffer += "\n\n";
      let index = buffer.indexOf("\n\n");
      while (index !== -1) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n").trim();
        if (data.length > 0 && data !== "[DONE]") {
          try {
            yield parseEvent(data);
          } catch (error) {
            throw new TransportError(`invalid SSE JSON: ${messageOf(error)}`, { phase: "stream" });
          }
        }
        index = buffer.indexOf("\n\n");
      }
      if (result.done) return;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    void reader.cancel().catch(() => {
    });
  }
}
async function* runTransport(settings, transport, request) {
  checkAbort(request.signal);
  if (transport === "sse") {
    yield* sseEvents(settings, request);
    return;
  }
  try {
    yield* websocketEvents(settings, request);
  } catch (error) {
    if (transport === "auto" && error instanceof TransportError && error.phase === "connect" && !request.signal?.aborted) {
      yield* sseEvents(settings, request);
      return;
    }
    throw error;
  }
}

// src/host/state.ts
var STATE_PATH = "/codex-ws/state";
function stateDir() {
  return join(process.env.DSH_HOME && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : join(homedir(), ".dsh"), "codex-ws");
}
function readState() {
  try {
    const parsed = JSON.parse(readFileSync2(join(stateDir(), "state.json"), "utf8"));
    return record(parsed);
  } catch {
    return {};
  }
}
function writeState(state) {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), `${JSON.stringify(state, null, 2)}
`);
}
function createToggles() {
  const stored = readState();
  const state = {
    transport: isTransport(stored.transport) ? stored.transport : void 0,
    fast: stored.fast === true
  };
  function persist(patch) {
    const next = { ...state, ...patch };
    writeState(next);
    Object.assign(state, next);
    if (next.transport === "sse") closeIdleSockets();
  }
  return { state, persist };
}
function registerStateRoute(ctx, publicState, persistState) {
  const { connection } = ctx;
  const sendJson = (res, status, payload) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(payload));
  };
  const rejected = (req, res) => {
    const rejection = connection?.requestRejection?.(req);
    if (rejection === void 0) return false;
    res.statusCode = rejection;
    res.end();
    return true;
  };
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4096) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: STATE_PATH,
      handler: async (req, res) => {
        try {
          if (rejected(req, res)) return;
          if (req.method === "GET") {
            sendJson(res, 200, await publicState());
            return;
          }
          if (req.method !== "POST") {
            res.statusCode = 405;
            res.setHeader("allow", "GET, POST");
            res.end();
            return;
          }
          const body = JSON.parse(await readBody(req));
          if (!isRecord(body) || !Object.hasOwn(body, "transport") && !Object.hasOwn(body, "fast")) {
            sendJson(res, 400, { error: "transport or fast is required" });
            return;
          }
          const patch = {};
          if (Object.hasOwn(body, "transport")) {
            const transport = typeof body.transport === "string" ? body.transport.toLowerCase() : "";
            if (!isTransport(transport)) {
              sendJson(res, 400, { error: `transport must be one of ${TRANSPORTS.join(", ")}` });
              return;
            }
            patch.transport = transport;
          }
          if (Object.hasOwn(body, "fast")) {
            if (typeof body.fast !== "boolean") {
              sendJson(res, 400, { error: "fast must be a boolean" });
              return;
            }
            patch.fast = body.fast;
          }
          persistState(patch);
          sendJson(res, 200, await publicState());
        } catch (error) {
          if (!res.headersSent) sendJson(res, 400, { error: error instanceof Error ? error.message : "bad request" });
          else res.end();
        }
      }
    }),
    `codex-ws: ${STATE_PATH}`
  );
}

// src/features/responses.ts
import { randomUUID } from "node:crypto";

// node_modules/@deepseek-ai/dsh-brand/lib/index.js
function brandString(value) {
  return value;
}

// node_modules/@deepseek-ai/dsh-llm/lib/types/brand.js
function ToolCallId(id) {
  return brandString(id);
}

// src/features/responses.ts
function promptCacheKey(sessionId) {
  const raw = typeof sessionId === "string" ? sessionId : "";
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64);
  return cleaned.length > 0 ? cleaned : void 0;
}
function wireEffort(effort) {
  if (effort === void 0 || effort === null || effort === "" || effort === "off") return void 0;
  if (effort === "minimal") return "low";
  if (typeof effort === "string" && ["low", "medium", "high", "xhigh", "max"].includes(effort)) return effort;
  return "xhigh";
}
function joinText(content) {
  return content.map((block) => block?.type === "text" && typeof block.text === "string" ? block.text : "").join("");
}
function inputParts(blocks) {
  if (!blocks.some((block) => block?.type === "input_image")) {
    const text2 = joinText(blocks);
    return text2 ? [{ type: "input_text", text: text2 }] : [];
  }
  return blocks.flatMap((block) => {
    if (block?.type === "input_image") return [block];
    return block?.type === "text" && block.text ? [{ type: "input_text", text: block.text }] : [];
  });
}
function buildCreateBody(settings, options, { transport }) {
  const messages = Array.isArray(options.messages) ? options.messages : [];
  const instructions = [];
  let index = 0;
  for (; index < messages.length; index += 1) {
    const message = messages[index];
    if (message?.role !== "system") break;
    const text2 = joinText(message.content);
    if (text2.length > 0) instructions.push(text2);
  }
  if (typeof options.system === "string" && options.system.length > 0) instructions.unshift(options.system);
  const items = [];
  for (; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message) continue;
    const blocks = Array.isArray(message.content) ? message.content : [];
    switch (message.role) {
      case "system": {
        const text2 = joinText(message.content);
        if (text2.length > 0) items.push(messageItem("developer", text2));
        break;
      }
      case "developer": {
        const text2 = joinText(message.content);
        if (text2.length > 0) items.push(messageItem("developer", text2));
        break;
      }
      case "user": {
        const content = inputParts(blocks);
        if (content.length > 0) items.push({ type: "message", role: "user", content });
        break;
      }
      case "assistant": {
        const text2 = joinText(message.content);
        if (text2.length > 0) items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: text2 }] });
        for (const block of blocks) {
          if (block?.type !== "tool-call") continue;
          items.push({
            type: "function_call",
            call_id: String(block.id ?? ""),
            name: String(block.name ?? ""),
            arguments: typeof block.arguments === "string" ? block.arguments : JSON.stringify(block.arguments ?? {})
          });
        }
        break;
      }
      case "tool": {
        const parts = inputParts(blocks);
        let output = parts;
        if (!parts.length) output = message.isError ? "(tool error)" : "(no output)";
        else if (parts.length === 1 && parts[0].type === "input_text") output = parts[0].text;
        items.push({ type: "function_call_output", call_id: String(message.toolCallId ?? ""), output });
        break;
      }
      default:
        break;
    }
  }
  if (items.length === 0) items.push(messageItem("user", "(empty request)"));
  const tools = (Array.isArray(options.tools) ? options.tools : []).filter((tool) => tool && typeof tool.name === "string" && tool.name.length > 0 && tool.deferLoading !== true).map((tool) => ({
    type: "function",
    name: tool.name,
    description: typeof tool.description === "string" ? tool.description : "",
    parameters: tool.parameters ?? { type: "object", properties: {} },
    strict: false
  }));
  const effort = wireEffort(options.reasoningEffort);
  const body = {
    model: options.model,
    ...settings.fast === true ? { service_tier: "priority" } : {},
    store: false,
    instructions: instructions.length > 0 ? instructions.join("\n\n") : void 0,
    input: items,
    tools: tools.length > 0 ? tools : void 0,
    tool_choice: tools.length > 0 ? "auto" : void 0,
    parallel_tool_calls: true,
    include: ["reasoning.encrypted_content"],
    prompt_cache_key: promptCacheKey(options.sessionId),
    ...options.maxTokens !== void 0 ? { max_output_tokens: Math.max(16, Math.floor(options.maxTokens)) } : {},
    ...options.temperature !== void 0 ? { temperature: options.temperature } : {},
    ...settings.verbosity.length > 0 ? { text: { verbosity: settings.verbosity } } : {},
    ...effort !== void 0 ? { reasoning: { effort, summary: "auto" } } : {}
  };
  if (transport === "sse") body.stream = true;
  return { body, requestId: randomUUID() };
}
function messageItem(role, text2) {
  return { type: "message", role, content: [{ type: "input_text", text: text2 }] };
}
function fileHandleText(attachment, readonlyPath) {
  const digest = String(attachment.attachmentId).slice(7, 15);
  const identity = `File ${JSON.stringify(attachment.name)} (${attachment.bytes} bytes, sha256:${digest})`;
  if (readonlyPath === void 0) {
    return `[${identity} was uploaded, but the current execution environment cannot access a readable path. Report that limitation if its contents are needed; do not claim to have read it.]`;
  }
  return `[${identity}: verbatim read-only copy saved at ${JSON.stringify(readonlyPath)}. Read that path with your file tools when its contents are needed; copy it to a writable location before modifying it. When delegating file work, include this saved path in the delegation prompt; only subagents sharing this execution environment can read it.]`;
}
var textOnlyImageText = (attachment) => `[image omitted because this model accepts text only; attachment sha256:${String(attachment.attachmentId).slice(7, 15)}]`;
async function projectOptions(options, { resolvePath, modelInfo, readImage, imageLimits }) {
  const messages = [];
  const images = /* @__PURE__ */ new Map();
  const lengths = [];
  let supportsImages;
  let changed = false;
  for (const message of options.messages) {
    if (!message) continue;
    let content = message.content;
    if (Array.isArray(content)) {
      let next = null;
      for (const [index, block] of message.content.entries()) {
        if (block?.type === "file") {
          next ??= content.slice(0, index);
          next.push({ type: "text", text: fileHandleText(block.attachment, resolvePath(block.attachment)) });
        } else if (block?.type === "image") {
          next ??= content.slice(0, index);
          const ref = block.attachment;
          if (block.offloaded === true) {
            next.push({ type: "text", text: `[image omitted to fit request image limits; attachment ${ref.attachmentId}]` });
            continue;
          }
          supportsImages ??= (await modelInfo()).inputModalities?.includes("image") ?? true;
          if (!supportsImages) {
            next.push({ type: "text", text: textOnlyImageText(ref) });
            continue;
          }
          if (message.role !== "user" && message.role !== "tool") {
            throw new Error(`Unsupported image in ${message.role} message`);
          }
          let part = images.get(ref.attachmentId);
          if (!part) {
            const { data, mediaType } = await readImage(ref);
            const encoded = Buffer.from(data).toString("base64");
            part = { type: "input_image", image_url: `data:${mediaType};base64,${encoded}` };
            images.set(ref.attachmentId, part);
          }
          lengths.push(part.image_url.length - part.image_url.indexOf(",") - 1);
          next.push(part);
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
  return changed ? { ...options, messages, tools } : options;
}
function checkImageLimits(lengths, limits) {
  const positive = (value, fallback) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
  const maxImages = positive(limits.maxRequestImages, 50);
  const maxBytes = positive(limits.maxRequestImageBytes, 20 * 1024 * 1024);
  const quantum = positive(limits.imageOffloadCountQuantum, Math.min(10, maxImages));
  const excess = Math.max(0, lengths.length - maxImages);
  const minimum = Math.ceil(excess / quantum) * quantum;
  let bytes = lengths.reduce((sum, n) => sum + n, 0);
  let count = 0;
  while (count < lengths.length && (count < minimum || bytes > maxBytes)) {
    bytes -= lengths[count++];
  }
  if (count > 0) {
    throw Object.assign(
      new Error(`Request images exceed the route budget; offload ${count} oldest image occurrence(s).`),
      { code: "IMAGE_OFFLOAD_REQUIRED", offloadImages: count }
    );
  }
}
function classifyFailure(message, code) {
  const text2 = `${message ?? ""} ${code ?? ""}`;
  if (/\b(?:401|403)\b|invalid[_ ]api[_ ]key|unauthorized|forbidden/i.test(text2)) return "AUTH";
  if (/insufficient[_ ]quota|quota[_ ]exceeded|balance/i.test(text2)) return "QUOTA_EXCEEDED";
  if (/\b429\b|rate.?limit/i.test(text2)) return "RATE_LIMIT";
  if (/\b5\d\d\b|internal server|bad gateway|service unavailable|upstream/i.test(text2)) return "SERVER";
  if (/context.*(length|window|exceed)|maximum context/i.test(text2)) return "CONTEXT_WINDOW_EXCEEDED";
  if (/websocket|connection|socket|network|fetch|terminated|premature|timed?\s?out|timeout/i.test(text2)) return "TRANSPORT";
  if (/\b400\b|invalid.?request/i.test(text2)) return "INVALID_REQUEST";
  return "PROVIDER_ERROR";
}
function failureOf(message, code) {
  return { message: (String(message ?? code ?? "") || "provider failure").slice(0, 500), code: classifyFailure(message, code) };
}
function usageOf(usage) {
  const u = record(usage);
  const input = Number(u.input_tokens ?? u.prompt_tokens ?? 0) || 0;
  const output = Number(u.output_tokens ?? u.completion_tokens ?? 0) || 0;
  const total = Number(u.total_tokens ?? input + output) || input + output;
  const cached = Number(record(u.input_tokens_details).cached_tokens ?? record(u.prompt_tokens_details).cached_tokens ?? 0) || 0;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: total,
    ...cached > 0 ? { cacheReadTokens: cached } : {}
  };
}
var ResponseStreamMapper = class {
  nextIndex = 0;
  parts = /* @__PURE__ */ new Map();
  itemBlocks = /* @__PURE__ */ new Map();
  sawText = false;
  sawToolCall = false;
  completed = false;
  get blockCount() {
    return this.nextIndex;
  }
  /** Open the next harness block index. */
  openBlock(store, key, blockType) {
    const index = this.nextIndex;
    this.nextIndex += 1;
    store.set(key, { index, text: "", closed: false });
    return { type: "block-start", index, blockType };
  }
  handleEvent(event) {
    if (!isRecord(event)) return [];
    switch (event.type) {
      case "response.output_item.added":
        return this.onItemAdded(record(event.item));
      case "response.content_part.added":
        return this.onPartAdded(event);
      case "response.output_text.delta":
        return this.onTextDelta(event);
      case "response.output_text.done":
        return this.onTextDone(event);
      case "response.content_part.done":
        return this.onPartDone(event);
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        return this.onReasoningDelta(event);
      case "response.function_call_arguments.delta":
        return this.onArgumentsDelta(event);
      case "response.output_item.done":
        return this.onItemDone(record(event.item));
      case "response.completed":
        return this.onCompleted(record(event.response));
      case "response.incomplete":
        return this.onIncomplete(record(event.response));
      case "response.failed":
        return this.onFailed(record(event.response));
      case "error":
        return this.onErrorEvent(event);
      default:
        return [];
    }
  }
  onItemAdded(item) {
    const id = String(item.id ?? "");
    if (item.type === "reasoning") {
      const chunk = this.openBlock(this.itemBlocks, `reasoning:${id}`, "reasoning");
      return [chunk];
    }
    if (item.type === "function_call") {
      const chunk = this.openBlock(this.itemBlocks, `call:${id}`, "tool-call");
      const entry = this.itemBlocks.get(`call:${id}`);
      if (!entry) return [];
      entry.id = ToolCallId(String(item.call_id ?? ""));
      entry.name = String(item.name ?? "");
      return [chunk];
    }
    if (item.type === "message") {
      return [];
    }
    return [];
  }
  onPartAdded(event) {
    const itemId = String(event.item_id ?? "");
    const part = record(event.part);
    if (part.type !== "output_text" && part.type !== "refusal") return [];
    const key = `text:${itemId}|${event.content_index}`;
    if (this.parts.has(key)) return [];
    const chunk = this.openBlock(this.parts, key, "text");
    return [chunk];
  }
  onTextDelta(event) {
    const key = `text:${event.item_id}|${event.content_index}`;
    const entry = this.parts.get(key);
    if (!entry || typeof event.delta !== "string") return [];
    entry.text += event.delta;
    this.sawText = this.sawText || entry.text.length > 0;
    return [{ type: "text-delta", index: entry.index, text: event.delta }];
  }
  onTextDone(event) {
    const key = `text:${event.item_id}|${event.content_index}`;
    const entry = this.parts.get(key);
    if (!entry) return [];
    if (typeof event.text === "string" && event.text.length > 0) entry.final = event.text;
    return [];
  }
  onReasoningDelta(event) {
    const entry = this.itemBlocks.get(`reasoning:${event.item_id}`);
    if (!entry || typeof event.delta !== "string") return [];
    entry.text += event.delta;
    return [{ type: "reasoning-delta", index: entry.index, text: event.delta }];
  }
  onArgumentsDelta(event) {
    const entry = this.itemBlocks.get(`call:${event.item_id}`);
    if (!entry || typeof event.delta !== "string") return [];
    entry.text += event.delta;
    return [
      {
        type: "tool-call-delta",
        index: entry.index,
        id: entry.id ?? ToolCallId(""),
        ...entry.name ? { name: entry.name } : {},
        argumentsDelta: event.delta
      }
    ];
  }
  onPartDone(event) {
    const key = `text:${event.item_id}|${event.content_index}`;
    const entry = this.parts.get(key);
    if (!entry || entry.closed) return [];
    entry.closed = true;
    const part = record(event.part);
    const text2 = (typeof part.text === "string" && part.text.length > 0 ? part.text : void 0) ?? entry.final ?? entry.text;
    this.sawText = this.sawText || text2.length > 0;
    return [{ type: "block-end", index: entry.index, block: { type: "text", text: text2 } }];
  }
  onItemDone(item) {
    const id = String(item.id ?? "");
    const chunks = [];
    if (item.type === "message") {
      for (const [key, entry] of this.parts) {
        if (!key.startsWith(`text:${id}|`) || entry.closed) continue;
        entry.closed = true;
        const text2 = entry.final ?? entry.text;
        this.sawText = this.sawText || text2.length > 0;
        chunks.push({ type: "block-end", index: entry.index, block: { type: "text", text: text2 } });
      }
      return chunks;
    }
    if (item.type === "reasoning") {
      const entry = this.itemBlocks.get(`reasoning:${id}`);
      if (!entry || entry.closed) return chunks;
      entry.closed = true;
      const summary = Array.isArray(item.summary) ? item.summary.map((part) => isRecord(part) && typeof part.text === "string" ? part.text : "").join("") : "";
      chunks.push({ type: "block-end", index: entry.index, block: { type: "reasoning", text: entry.text || summary } });
      return chunks;
    }
    if (item.type === "function_call") {
      const entry = this.itemBlocks.get(`call:${id}`);
      if (!entry || entry.closed) return chunks;
      entry.closed = true;
      this.sawToolCall = true;
      const callId = ToolCallId(String(item.call_id ?? entry.id ?? ""));
      const name2 = String(item.name ?? entry.name ?? "");
      const argumentsText = typeof item.arguments === "string" && item.arguments.length > 0 ? item.arguments : entry.text || "{}";
      chunks.push({
        type: "block-end",
        index: entry.index,
        block: { type: "tool-call", id: callId, name: name2, arguments: argumentsText }
      });
      return chunks;
    }
    return chunks;
  }
  /** Close every still-open block (used when a terminal event arrives early). */
  closeOpenBlocks() {
    const chunks = [];
    for (const [key, entry] of this.parts) {
      if (entry.closed) continue;
      entry.closed = true;
      const text2 = entry.final ?? entry.text;
      this.sawText = this.sawText || text2.length > 0;
      chunks.push({ type: "block-end", index: entry.index, block: { type: "text", text: text2 } });
      this.parts.delete(key);
    }
    for (const [key, entry] of this.itemBlocks) {
      if (entry.closed) continue;
      entry.closed = true;
      if (key.startsWith("reasoning:")) {
        chunks.push({ type: "block-end", index: entry.index, block: { type: "reasoning", text: entry.text } });
      } else if (key.startsWith("call:")) {
        this.sawToolCall = true;
        chunks.push({
          type: "block-end",
          index: entry.index,
          block: { type: "tool-call", id: entry.id ?? ToolCallId(""), name: entry.name ?? "", arguments: entry.text || "{}" }
        });
      }
    }
    return chunks;
  }
  onCompleted(response) {
    if (this.completed) return [];
    this.completed = true;
    const chunks = this.closeOpenBlocks();
    chunks.push({ type: "usage", usage: usageOf(response.usage) });
    if (!this.sawText && !this.sawToolCall) {
      chunks.push({
        type: "finish",
        reason: { kind: "error", failure: { message: `model "${response.model ?? ""}" returned a completed response with no content`, code: "EMPTY_RESPONSE" } }
      });
      return chunks;
    }
    chunks.push({ type: "finish", reason: this.sawToolCall ? { kind: "tool-calls" } : { kind: "stop" } });
    return chunks;
  }
  onIncomplete(response) {
    if (this.completed) return [];
    this.completed = true;
    const chunks = this.closeOpenBlocks();
    if (response.usage) chunks.push({ type: "usage", usage: usageOf(response.usage) });
    const reason = record(response.incomplete_details).reason;
    if (this.sawToolCall) {
      chunks.push({ type: "finish", reason: { kind: "tool-calls" } });
    } else if (reason === "max_output_tokens") {
      chunks.push({ type: "finish", reason: { kind: "max-tokens" } });
    } else {
      chunks.push({
        type: "finish",
        reason: { kind: "error", failure: failureOf(`response incomplete: ${reason ?? "unknown reason"}`, reason) }
      });
    }
    return chunks;
  }
  onFailed(response) {
    if (this.completed) return [];
    this.completed = true;
    const chunks = this.closeOpenBlocks();
    const error = record(response.error);
    chunks.push({ type: "finish", reason: { kind: "error", failure: failureOf(error.message ?? "response failed", error.code) } });
    return chunks;
  }
  onErrorEvent(event) {
    if (this.completed) return [];
    this.completed = true;
    const chunks = this.closeOpenBlocks();
    const error = record(event.error);
    const message = error.message ?? event.message ?? "provider error";
    const code = error.code ?? event.code;
    chunks.push({ type: "finish", reason: { kind: "error", failure: failureOf(message, code) } });
    return chunks;
  }
};
function abortedFinish(message = "request aborted by caller") {
  return { type: "finish", reason: { kind: "aborted", failure: { message, code: "ABORTED" } } };
}
function errorFinish(error, { aborted = false } = {}) {
  const failure = failureOf(error instanceof Error ? error.message : String(error), record(error).code);
  return {
    type: "finish",
    reason: aborted ? { kind: "aborted", failure: { ...failure, code: "ABORTED" } } : { kind: "error", failure }
  };
}

// src/features/stream.ts
async function* interceptedStream(options, resolveRuntime, projection) {
  const { settings, transport } = await resolveRuntime();
  if (settings.configurationError) {
    yield {
      type: "finish",
      reason: {
        kind: "error",
        failure: {
          message: settings.configurationError,
          code: "INVALID_CONFIGURATION"
        }
      }
    };
    return;
  }
  const mapper = new ResponseStreamMapper();
  try {
    options.signal?.throwIfAborted();
    const projected = await projectOptions(options, projection);
    options.signal?.throwIfAborted();
    const { body, requestId } = buildCreateBody(settings, projected, { transport });
    for await (const event of runTransport(settings, transport, { body, requestId, sessionId: options.sessionId, signal: options.signal })) {
      for (const chunk of mapper.handleEvent(event)) yield chunk;
    }
    if (!mapper.completed) {
      yield errorFinish(new TransportError("stream ended without a terminal response event", { phase: "stream" }), {
        aborted: options.signal?.aborted === true
      });
    }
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
      yield errorFinish(
        new TransportError(
          `${error.message} — WebSocket 连接失败；可点输入框旁的按钮切到 SSE，或在插件配置里把 transport 设为 auto`,
          { code: error.code }
        )
      );
      return;
    }
    yield errorFinish(error);
  }
}

// src/index.ts
var name = "codex-ws";
var inject = ["llm", "webServer", "connection", "settings"];
function apply(ctx, config) {
  const { state, persist } = createToggles();
  const { eligibleRoutes, routeProfile, runtimeSync, runtime, publicState } = createRuntime(ctx, config, state);
  ctx.effect(() => closeIdleSockets, "codex-ws: close idle sockets");
  registerStateRoute(ctx, publicState, persist);
  const fileReadPath = (attachment) => {
    if (attachment === null || typeof attachment !== "object") return void 0;
    try {
      const resolved = ctx.llm.fileReadPath?.(attachment);
      return typeof resolved === "string" ? resolved : void 0;
    } catch {
      return void 0;
    }
  };
  ctx.on("llm/stream", (options, next) => {
    const route = options?.provider === TARGET_PROVIDER ? { provider: TARGET_PROVIDER, entry: void 0 } : eligibleRequest(eligibleRoutes(), options);
    if (route === void 0) return next();
    const { transport, fast } = runtimeSync();
    if (transport === "sse" && !fast) return next();
    const { provider, model, signal } = options;
    return interceptedStream(options, () => runtime(route), {
      resolvePath: fileReadPath,
      modelInfo: () => ctx.llm.resolveModelInfo(provider, model, signal),
      imageLimits: () => routeProfile(route.entry ?? ctx.llm.listConfigurableProviders?.().find((p) => p.provider === provider)),
      readImage: (ref) => {
        const store = ctx.get("attachments");
        if (!store?.readImageRequest) throw new Error("DSH image attachment service is unavailable");
        return store.readImageRequest(ref, ctx.llm.imageRequestTarget(provider, model, ref), signal);
      }
    });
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
