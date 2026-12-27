// 由 npm run build 从 TypeScript 生成。
"use strict";
(() => {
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
  function videoType(name) {
    const dot = name.lastIndexOf(".");
    return dot < 0 ? void 0 : videoTypes.get(name.slice(dot + 1).toLowerCase());
  }
  function isVideoRead(value) {
    if (!isRecord(value)) return false;
    const { message, index, name, start, end } = value;
    return validId(message) && typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && validId(name) && !!videoType(name) && typeof start === "number" && start >= 0 && typeof end === "number" && end > start && Number.isFinite(end);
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

  // src/client/adapter.ts
  function sessionDirectory(ctx, sessionId) {
    if (typeof sessionId !== "string" || !sessionId) return {};
    try {
      const directory = ctx.modelDirectories.directoryFor(sessionId);
      return {
        sessionId,
        directory: directory.store,
        selectEffort: typeof directory.select === "function" ? (selection) => directory.select(selection) : void 0
      };
    } catch {
      return {};
    }
  }
  function registerViews(ctx, Card, Status, Menu, refresh) {
    const { slots } = ctx;
    if (typeof slots?.inject !== "function" || typeof slots.register !== "function") return;
    const card = "settings.models.provider-card";
    slots.inject(card, () => slots.register({ name: card, key: "llm-pi-ai" }, Card));
    const right = "conversation.input.right";
    slots.inject(right, () => slots.register({
      name: right,
      id: "codex-ws-status",
      order: 1e3,
      inject: (sessionId) => sessionDirectory(ctx, sessionId)
    }, Status));
    const options = "conversation.input.model.options";
    slots.inject(options, () => slots.register({
      name: options,
      id: "codex-ws-persistent",
      order: -100,
      inject: (sessionId) => sessionDirectory(ctx, sessionId)
    }, Menu));
    ctx.effect(() => {
      const disposers = [
        ctx.remote.$on("settings/document-updated", refresh),
        ctx.remote.$on("llm/adapters-updated", refresh),
        ctx.on("connection/reset", refresh)
      ];
      window.addEventListener("focus", refresh);
      return () => {
        window.removeEventListener("focus", refresh);
        for (const dispose of disposers) dispose();
      };
    }, "codex-ws: refresh provider settings");
  }
  var STATE_ROUTE = "codex-ws/state";
  async function selectPersistent(sessionId, provider, model, persistent) {
    const response = await fetch(STATE_ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, provider, model, persistent })
    });
    if (!response.ok) throw Error("Persistent selection unavailable");
    const value = await response.json();
    if (!isRecord(value) || value.persistent !== persistent) throw Error("Persistent selection not confirmed");
  }
  async function request(init) {
    const response = await fetch(STATE_ROUTE, init);
    if (!response.ok) throw Error(response.status === 409 ? "Model unavailable" : "Provider settings unavailable");
    const value = await response.json();
    if (!isRecord(value) || !Array.isArray(value.providers) || !value.providers.every(isProviderState)) {
      throw Error("Unexpected provider settings");
    }
    return value.providers;
  }
  function createProviderStore() {
    let snapshot = [];
    let revision = 0;
    const listeners = /* @__PURE__ */ new Set();
    const publish = (rows) => {
      snapshot = rows;
      for (const listener of listeners) listener();
    };
    async function refresh() {
      if (!listeners.size) return;
      const version = ++revision;
      const rows = await request().catch(() => []);
      if (version === revision) publish(rows);
    }
    async function save(provider, patch) {
      const rows = await request({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, ...patch })
      });
      const updated = rows.find((row) => row.provider === provider);
      if (!updated) throw Error("Provider unavailable");
      revision++;
      publish(snapshot.map((row) => row.provider === provider ? updated : row));
    }
    return {
      refresh,
      save,
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener);
        if (listeners.size === 1) void refresh();
        return () => {
          listeners.delete(listener);
        };
      }
    };
  }

  // src/client/slider.ts
  var holdMs = 1e3;
  function position(index, count) {
    if (count <= 1) return "50%";
    return `calc(13px + (100% - 26px) * ${index / (count - 1)})`;
  }
  function bindSlider(row, { count, index, active, pull, preview, commit }) {
    const range = row.querySelector('input[type="range"]');
    if (!range) return;
    const last = count - 1;
    const clamp = (n) => Math.max(0, Math.min(last, n));
    let drag;
    let charge;
    let wheel;
    let cursor;
    let suppressClick = false;
    const show = (next, overshoot = 0) => {
      const snap = Math.round(next);
      row.style.setProperty("--cw-drag", overshoot > 0 ? `calc(100% - ${13 - overshoot}px)` : position(next, count));
      if (cursor === void 0 || Math.round(cursor) !== snap) preview(snap);
      cursor = next;
    };
    const disarm = () => {
      if (charge === void 0) return;
      window.clearTimeout(charge);
      charge = void 0;
      pull?.(void 0);
    };
    const finish = (save) => {
      const next = cursor;
      disarm();
      window.clearTimeout(wheel);
      wheel = void 0;
      cursor = void 0;
      drag = void 0;
      row.style.removeProperty("--cw-drag");
      row.style.removeProperty("--cw-pull");
      delete row.dataset.dragging;
      if (next === void 0) return;
      if (save) commit(Math.round(next));
      else preview(void 0);
    };
    const arm = (touch) => {
      if (!pull || charge !== void 0) return;
      pull("approach");
      charge = window.setTimeout(() => {
        pull("hold");
        charge = window.setTimeout(() => {
          finish(false);
          commit("persistent");
        }, holdMs);
      }, touch ? 400 : 1e3);
    };
    const point = ({ clientX: x, clientY: y }) => {
      if (!drag) return;
      const { left, span, start, offset, dock, touch } = drag;
      if (Math.abs(x - start) > 2 && !row.hasAttribute("data-dragging")) row.dataset.dragging = "";
      const beyond = x - offset - left - span;
      if (!active && pull && x - start > 5 && beyond > (touch ? 9 : 14) && Math.abs(y - drag.y) < 54) {
        show(last, 13 + Math.min(7, Math.max(0, beyond - 13) * 0.25));
        arm(touch);
        return;
      }
      disarm();
      if (dock && beyond > 13) {
        if (start - x > 4) suppressClick = true;
        row.style.setProperty("--cw-pull", `${Math.max(0, start - x)}px`);
        if (cursor !== void 0) {
          cursor = void 0;
          preview(void 0);
          row.style.removeProperty("--cw-drag");
        }
        return;
      }
      if (dock) suppressClick = true;
      show(clamp((x - offset - left) / span * last), dock && last > 0 ? beyond : 0);
    };
    const down = (event) => {
      if (event.button !== 0 || !event.isPrimary || drag || !(event.target instanceof HTMLElement)) return;
      suppressClick = false;
      const orb = event.target.closest(".cw-infinity");
      const dock = !!orb;
      if (dock ? !active : event.target !== range) return;
      if (wheel !== void 0) finish(false);
      const rect = range.getBoundingClientRect();
      const left = rect.left + 13;
      const span = Math.max(1, rect.width - 26);
      const distance = event.clientX - left - index / Math.max(1, last) * span;
      const box = orb?.getBoundingClientRect();
      const offset = box ? event.clientX - box.left - box.width / 2 : !active && index >= 0 && Math.abs(distance) <= 14 ? distance : 0;
      drag = { id: event.pointerId, start: event.clientX, y: event.clientY, left, span, offset, dock, touch: event.pointerType === "touch" };
      event.target.setPointerCapture(event.pointerId);
      if (!dock) {
        event.preventDefault();
        if (event.pointerType !== "touch") range.focus({ preventScroll: true });
        point(event);
      }
    };
    const move = (event) => {
      if (drag?.id === event.pointerId) point(event);
    };
    const up = (event) => {
      if (drag?.id !== event.pointerId) return;
      point(event);
      finish(true);
    };
    const blur = () => finish(false);
    const cancel = (event) => {
      if (drag?.id === event.pointerId) finish(false);
    };
    const click = (event) => {
      if (suppressClick && event.detail) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const scroll = (event) => {
      if (event.ctrlKey || drag) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : -event.deltaY;
      if (!delta || active && cursor === void 0 && delta > 0) return;
      event.preventDefault();
      const step = event.deltaMode ? Math.sign(delta) : Math.max(-1, Math.min(1, delta / 60));
      show(clamp((cursor ?? (active ? count : Math.max(0, index))) + step));
      window.clearTimeout(wheel);
      wheel = window.setTimeout(() => finish(true), 140);
    };
    window.addEventListener("blur", blur);
    row.addEventListener("pointerdown", down);
    row.addEventListener("pointermove", move);
    row.addEventListener("pointerup", up);
    row.addEventListener("pointercancel", cancel);
    row.addEventListener("lostpointercapture", cancel);
    row.addEventListener("click", click, true);
    row.addEventListener("wheel", scroll, { passive: false });
    return () => {
      finish(false);
      window.removeEventListener("blur", blur);
      row.removeEventListener("pointerdown", down);
      row.removeEventListener("pointermove", move);
      row.removeEventListener("pointerup", up);
      row.removeEventListener("pointercancel", cancel);
      row.removeEventListener("lostpointercapture", cancel);
      row.removeEventListener("click", click, true);
      row.removeEventListener("wheel", scroll);
    };
  }

  // src/client/power-style.ts
  var powerStyle = `
[role="menu"]:has(.cw-power[data-surface="native"]),
body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) {
  box-sizing:border-box; width:min(256px, calc(100vw - 24px)); min-width:0; padding:0;
  border:.5px solid var(--dsw-alias-border-l3); border-radius:16px; corner-shape:round;
  background:var(--dsw-alias-bg-layer-2); box-shadow:0 5px 14px var(--dsw-alias-border-l1),0 2px 5px var(--dsw-alias-border-l1);
}
/* Only replace the two host rows represented by the card. */
[role="menu"]:has(.cw-power[data-surface="native"]) > button[role="menuitem"]:has([data-provider-id][data-model-id]),
[role="menu"]:has(.cw-power[data-surface="native"][data-efforts]) > button[role="menuitem"]:has([data-provider-id][data-model-id]) + button[role="menuitem"]:has(> span + span + svg),
body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) > .dsh-claude-effort { display:none }
.cw-power {
  --cw-blue:var(--dsw-alias-state-business-primary);
  --cw-edge:var(--dsw-alias-border-l2); --cw-ink:var(--dsw-alias-label-primary);
  --cw-muted:color-mix(in srgb,var(--cw-ink) 60%,var(--dsw-alias-bg-layer-2));
  position:relative; box-sizing:border-box; min-width:0; width:100%; flex:none;
  padding:10px 12px; display:flex; flex-direction:column; align-items:stretch; text-align:center;
  font-family:inherit; letter-spacing:normal; line-height:1; font-size:12px; color:var(--cw-ink);
  user-select:none; -webkit-user-select:none; -webkit-tap-highlight-color:transparent;
}
@supports (color: oklch(from currentColor l c h)) {
  .cw-power { --cw-blue:oklch(from var(--dsw-alias-state-business-primary) clamp(.628, l, .635) .196 253) }
}
.cw-power[data-surface="inline"] { min-width:min(225px, calc(100vw - 64px)); padding:9px 8px }
.cw-power button { appearance:none; box-sizing:border-box; font:inherit; margin:0; padding:0; border:0;
  background:transparent; color:var(--cw-muted); cursor:pointer; display:flex; align-items:center; justify-content:center;
  flex:none; border-radius:50%; corner-shape:round; transition:background .14s,color .14s; }
.cw-power svg { display:block; flex:none; pointer-events:none; }
.cw-power .cw-title { font-size:14px; line-height:19px; font-weight:550; margin:0 28px;
  color:color-mix(in srgb,var(--cw-blue) 62%,var(--cw-ink)); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.cw-power .cw-title > span { display:block; animation:cw-level .16s ease-out; overflow:hidden; text-overflow:ellipsis }
@keyframes cw-level { from { opacity:.5; transform:translateY(2px) } }
.cw-power .cw-model { max-width:calc(100% - 38px); align-self:center; line-height:18px; min-height:18px; border-radius:5px;
  font-size:12px; display:flex; align-items:center; gap:2px; color:var(--cw-muted); padding:0 4px; }
.cw-power .cw-model span { text-overflow:ellipsis; white-space:nowrap; overflow:hidden }
.cw-power .cw-model svg { opacity:.78 }
.cw-power .cw-reset, .cw-power .cw-lock { position:absolute; top:6px; right:6px; width:28px; height:28px; color:var(--dsw-alias-label-tertiary) }
.cw-power .cw-lock { display:grid; place-items:center }
.cw-power .cw-row { display:flex; gap:8px; align-items:center; margin-top:11px; height:28px; min-width:0 }
.cw-power .cw-infinity { height:var(--cw-orb); width:var(--cw-orb); border:1px solid var(--cw-edge); color:var(--cw-muted) }
.cw-power button:hover:not(:disabled) { color:var(--cw-ink); background:var(--dsw-alias-interactive-bg-hover) }
.cw-power button:focus-visible, .cw-power .cw-rail:has(:focus-visible) { outline:2px solid var(--cw-blue); outline-offset:2px }
.cw-power .cw-rail { min-width:0; flex:1 1 auto; height:24px; border-radius:99px; corner-shape:round;
  --cw-pos:var(--cw-drag,var(--cw-stop)); --cw-snap:.22s cubic-bezier(.19,.94,.34,1.1);
  position:relative; background:var(--cw-edge); box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l1) }
.cw-power:not([data-infinite]) .cw-rail[data-paused] { opacity:.43 }
.cw-power .cw-fill { position:absolute; inset:0; background:var(--cw-blue); border-radius:inherit; corner-shape:round;
  clip-path:inset(0 calc(100% - var(--cw-pos)) 0 0); transition:clip-path var(--cw-snap) }
.cw-power .cw-point, .cw-power .cw-knob { position:absolute; top:50%; transform:translate(-50%,-50%);
  width:4px; height:4px; border-radius:50%; corner-shape:round; background:var(--cw-ink); opacity:.28; pointer-events:none }
.cw-power .cw-point[data-lit] { background:var(--dsw-alias-label-on-color); opacity:.42 }
.cw-power .cw-knob { left:var(--cw-pos); width:var(--cw-orb); height:var(--cw-orb); opacity:1; box-sizing:border-box; z-index:1;
  background:var(--dsw-alias-label-on-color); border:.5px solid var(--cw-edge);
  box-shadow:0 1px 2px var(--dsw-alias-border-l1),0 2px 5px var(--dsw-alias-border-l1) }
.cw-power:not([data-infinite]) .cw-rail:active:not([data-paused]) .cw-knob { transform:translate(-50%,-50%) scale(1.13) }
.cw-power .cw-rail input[type="range"] { appearance:none; position:absolute; opacity:0; cursor:pointer; box-sizing:border-box;
  width:100%; height:36px; inset:-6px 0 auto; border:0; padding:0; margin:0; touch-action:pan-y pinch-zoom; -webkit-touch-callout:none }
.cw-power .cw-rail input[type="range"]:disabled { cursor:default }
.cw-power input[type="range"]::-webkit-slider-thumb { appearance:none; width:26px; height:28px }
.cw-power input[type="range"]::-moz-range-thumb { width:26px; height:28px; border:0 }
.cw-power .cw-error { margin-top:6px; color:var(--dsw-alias-state-error-primary); line-height:16px; overflow-wrap:anywhere }
.cw-power {
  --cw-orb:28px; --cw-dock:calc(8px + var(--cw-orb) / 2);
  --cw-violet:var(--dsw-alias-state-business-primary); --cw-night:var(--dsw-alias-label-deep-diving);
  --cw-glow:var(--dsw-alias-state-business-primary); --cw-snow:var(--dsw-alias-label-on-color);
}
@supports (color: oklch(from currentColor l c h)) {
  .cw-power {
    --cw-violet:oklch(from var(--dsw-alias-state-business-primary) .438 .145 300);
    --cw-night:oklch(from var(--dsw-alias-state-business-primary) .255 .114 293);
    --cw-glow:oklch(from var(--dsw-alias-state-business-primary) .595 .153 300);
    --cw-plasma:oklch(from var(--dsw-alias-state-business-primary) .61 .23 291);
    --cw-spark:oklch(from var(--dsw-alias-state-business-primary) .747 .178 301);
  }
}
.cw-power:is([data-infinite],[data-pull=hold]) .cw-title { color:color-mix(in srgb,var(--cw-violet) 82%,var(--cw-ink)) }
[data-ds-dark-theme] .cw-power:is([data-infinite],[data-pull=hold]) .cw-title { color:color-mix(in srgb,var(--cw-glow),var(--cw-ink) 40%) }
.cw-power .cw-title { transition:color .24s }
.cw-power .cw-infinity { position:relative; z-index:2; touch-action:pan-y pinch-zoom; -webkit-touch-callout:none;
  background:var(--dsw-alias-bg-layer-2); transition:color .22s,box-shadow .22s,transform .2s,translate .18s }
.cw-power .cw-infinity svg { position:relative }
.cw-power[data-pull] .cw-infinity, .cw-power[data-pull] .cw-infinity:hover:not(:disabled) {
  color:var(--cw-muted); background:var(--cw-snow); border-color:transparent; box-shadow:1px 1px 4px var(--cw-edge) }
.cw-power[data-pull] .cw-infinity::before { content:""; position:absolute; inset:3px 50% 3px -12px;
  background:var(--cw-snow); border-radius:40%; pointer-events:none }
.cw-power[data-pull=hold] .cw-infinity { color:var(--cw-edge) }
.cw-power .cw-charge { stroke:var(--cw-violet); stroke-dasharray:1; animation:cw-charge ${holdMs}ms linear }
@keyframes cw-charge { from { stroke-dashoffset:1 } to { stroke-dashoffset:0 } }
.cw-power[data-infinite] .cw-infinity, .cw-power[data-infinite] .cw-infinity:hover:not(:disabled) {
  color:var(--cw-violet); background:var(--cw-snow); border-color:var(--cw-edge);
  box-shadow:0 1px 3px var(--dsw-alias-border-l2),0 2px 6px var(--dsw-alias-border-l1) }
@media (hover:hover) and (pointer:fine) {
  .cw-power:not([data-pull]) .cw-row:not([data-dragging]) .cw-infinity:hover:not(:disabled) { transform:scale(1.045) }
}
.cw-power .cw-infinity:active:not(:disabled) { transform:scale(.93) }
.cw-power .cw-infinity[aria-checked=true] svg { animation:cw-orbit .48s cubic-bezier(.22,.8,.22,1) }
.cw-power .cw-infinity[aria-checked=true]:disabled { opacity:1 }
.cw-power .cw-reset svg { transition:transform .26s }
.cw-power .cw-reset:hover:not(:disabled) svg { transform:rotate(-38deg) }
.cw-power .cw-sky {
  position:absolute; overflow:hidden; pointer-events:none; inset:0 calc(-1 * var(--cw-dock)) 0 0; border-radius:99px 0 0 99px;
  background:linear-gradient(95deg,color-mix(in srgb,var(--cw-violet) 65%,var(--cw-night)),var(--cw-night) 92%);
  isolation:isolate; opacity:0; clip-path:inset(0 var(--cw-dock) 0 0 round 99px);
  transition:clip-path .36s cubic-bezier(.2,.76,.2,1),opacity .24s;
}
.cw-power:is([data-pull],[data-infinite]) .cw-sky { opacity:1; clip-path:inset(0 var(--cw-pull,0px) 0 0 round 99px 0 0 99px) }
.cw-power[data-pull] .cw-sky { background:linear-gradient(100deg,color-mix(in srgb,var(--cw-blue) 66%,var(--cw-night)),
  var(--cw-plasma,var(--cw-violet)) 60%,var(--cw-blue)); animation:cw-join .22s ease-out }
@keyframes cw-join { from { opacity:.2 } }
.cw-power[data-infinite] .cw-infinity { translate:calc(-1 * var(--cw-pull,0px)) 0 }
.cw-power:is([data-infinite],[data-pull]) .cw-sky::before, .cw-power:is([data-infinite],[data-pull]) .cw-sky::after {
  content:""; position:absolute; inset:-150% -50%; will-change:transform;
  background:radial-gradient(ellipse 23% 90% at 50% 45%,var(--cw-glow),transparent 100%);
  animation:cw-aurora 6.4s ease-in-out infinite alternate;
}
.cw-power[data-pull] .cw-sky::before { background:radial-gradient(ellipse 31% 90% at 48% 50%,var(--cw-spark,var(--cw-glow)),transparent);
  animation-duration:1.7s; animation-delay:-.82s }
.cw-power[data-infinite] .cw-sky::after {
  inset:-100% -55%; background:radial-gradient(ellipse 24% 72% at 50% 60%,color-mix(in srgb,var(--cw-snow) 18%,var(--cw-glow)),transparent);
  animation-duration:4.7s; animation-direction:alternate-reverse; animation-delay:-1.7s; opacity:.42;
}
.cw-power .cw-star { position:absolute; z-index:1; width:var(--size); height:var(--size); border-radius:50%;
  background:var(--cw-snow); box-shadow:0 0 3px color-mix(in srgb,var(--cw-snow) 22%,transparent); opacity:.52;
  animation:cw-drift var(--speed) linear var(--offset) infinite; }
.cw-power .cw-knob { transition:left var(--cw-snap),opacity .16s,transform .16s ease }
.cw-power[data-infinite] .cw-knob { opacity:0; transform:translate(-50%,-50%) scale(.55) }
.cw-power .cw-row[data-dragging] :is(.cw-knob,.cw-fill,.cw-sky,.cw-infinity) { transition:none }
.cw-power[data-pull] .cw-row .cw-knob { box-shadow:0 1px 4px var(--cw-edge); border-color:transparent }
.cw-power .cw-row[data-dragging] :is(input,.cw-infinity) { cursor:grabbing }
.cw-power[data-infinite] .cw-infinity:not(:disabled) { cursor:grab }
@keyframes cw-drift {
  0% { opacity:0; transform:translate3d(0,0,0) scale(.4) }
  16% { opacity:.48 } 38% { opacity:.22 }
  54% { opacity:.8; transform:translate3d(calc(var(--dx) * .52),var(--dy),0) scale(1) }
  72% { opacity:.37 } 86% { opacity:.56 }
  100% { opacity:0; transform:translate3d(var(--dx),0,0) scale(.6) }
}
@keyframes cw-aurora { from { transform:translate3d(-14%,0,0) rotate(-7deg) } to { transform:translate3d(14%,0,0) rotate(8deg) } }
@keyframes cw-orbit { from { transform:rotate(-90deg) scale(.75) } to { transform:rotate(0) scale(1) } }
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky *,
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky::before,
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky::after { animation-play-state:paused }
@media (prefers-reduced-motion:reduce) {
  .cw-power *, .cw-power .cw-sky::before, .cw-power .cw-sky::after { animation:none !important; transition:none !important }
}
@media (pointer:coarse), (max-width:540px) {
  [role="menu"]:has(.cw-power[data-surface="native"]),
  body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) { width:min(300px, calc(100vw - 24px)) }
  .cw-power { --cw-orb:32px; padding:10px 16px 8px }
  .cw-power[data-surface=inline] { min-width:0; padding-inline:12px }
  .cw-power .cw-title { font-size:15px; line-height:21px; margin-inline:34px }
  .cw-power .cw-row { height:44px; margin-top:4px }
  .cw-power .cw-rail { height:26px }
  .cw-power .cw-rail input[type="range"] { height:44px; top:-9px }
  .cw-power .cw-infinity::after { content:""; position:absolute; inset:-7px; border-radius:50% }
  .cw-power .cw-reset, .cw-power .cw-lock { top:0; right:2px; width:44px; height:44px }
  .cw-power .cw-model { min-height:26px; max-width:calc(100% - 68px); font-size:13px; position:relative }
  .cw-power button.cw-model::before { content:""; position:absolute; inset:-17px 0 -1px }
}
`;

  // src/client/theme-bridge.ts
  var composerStyle = `
[data-composer-card]:has(.cw-theme-anchor) .dsh-claude-model-seat .dsh-claude-effort-btn {
  box-sizing:border-box; inline-size:5em; justify-content:center;
}
[data-composer-card]:has(.cw-theme-anchor) .dsh-claude-model-seat .dsh-claude-effort-btn-label {
  min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
}
/* The theme has its own dedicated effort indicator. Keep the status announcement
   accessible without adding another ∞ to the width of the transport badge. */
[data-composer-card]:has(.dsh-claude-model-seat .dsh-claude-effort-btn) .dsh-codex-ws-status .cw-persistent-on {
  position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden;
}
[data-composer-card]:has(.cw-persistent-on) .dsh-claude-model-seat .dsh-claude-effort-btn-label { display:none }
[data-composer-card]:has(.cw-persistent-on) .dsh-claude-model-seat .dsh-claude-effort-btn::after { content:"∞"; font-size:16px }
`;
  var mainMenu = '.dsh-claude-model-popover[data-dsh-claude-model-owner="composer"]:not(.dsh-claude-model-popover-sub)';
  var rateSlot = "[data-dsh-claude-rate-badge]";
  function ratePlaceholders(list) {
    const rules = [];
    for (const slot of list.querySelectorAll(rateSlot)) {
      const cell = slot.firstElementChild;
      if (!cell || !cell.getClientRects().length) continue;
      const { width, height } = getComputedStyle(cell);
      if (!parseFloat(width) || !parseFloat(height)) continue;
      let path = "";
      for (let row = slot.parentElement; row && row !== list; row = row.parentElement) {
        if (!row.parentElement) break;
        const index = Array.prototype.indexOf.call(row.parentElement.children, row) + 1;
        path = ` > :nth-child(${index})` + path;
      }
      rules.push(`${mainMenu}[data-open="true"] > .dsh-claude-popover-body${path} > ${rateSlot}:empty {
      display:inline-flex !important; flex:none; width:${width}; height:${height}; pointer-events:none;
    }`);
    }
    return rules.join("\n");
  }
  function bindThemeMenu(panel) {
    const menu = panel.closest(mainMenu);
    const list = menu?.querySelector(":scope > .dsh-claude-popover-body");
    const footer = panel.closest(".dsh-claude-model-footer");
    if (!menu || !list || !footer) return;
    const style = document.createElement("style");
    panel.appendChild(style);
    let focus = null;
    let scrollTop = 0;
    const rememberScroll = () => {
      scrollTop = list.scrollTop;
    };
    const observer = new MutationObserver((records) => {
      if (menu.dataset.open !== "true") {
        style.textContent = "";
        focus = null;
        return;
      }
      if (!records.some((record2) => [...record2.removedNodes].some((node) => node.contains(panel)))) return;
      if (list.scrollTop !== scrollTop) list.scrollTop = scrollTop;
      if (focus?.isConnected && document.activeElement === document.body) focus.focus({ preventScroll: true });
    });
    observer.observe(menu, { attributeFilter: ["data-open"] });
    observer.observe(footer, { childList: true });
    list.addEventListener("scroll", rememberScroll);
    return {
      beforeSelect() {
        const active = document.activeElement;
        focus = active instanceof HTMLElement && panel.contains(active) ? active : null;
        rememberScroll();
        const css = ratePlaceholders(list);
        if (css && style.textContent !== css) style.textContent = css;
      },
      dispose() {
        observer.disconnect();
        list.removeEventListener("scroll", rememberScroll);
        style.remove();
      }
    };
  }
  function createThemeBridge(React, portal, Panel) {
    return function ThemeBridge(props) {
      const anchor = React.useRef(null);
      const [target, setTarget] = React.useState();
      const model = React.useRef(null);
      const effort = React.useRef(null);
      const open = React.useCallback(() => model.current?.click(), []);
      React.useLayoutEffect(() => {
        const card = anchor.current?.closest("[data-composer-card]");
        if (!card) return;
        const locate = (event) => {
          if (event && !(event.target instanceof Element && event.target.closest(".dsh-claude-effort-btn"))) return;
          const seat = card.querySelector(".dsh-claude-model-seat:has(.dsh-claude-effort-btn)");
          const picker = seat?.querySelector(".dsh-claude-model-btn");
          const host = document.querySelector('.dsh-claude-effort-popover[data-dsh-claude-model-owner="composer"]');
          if (!seat || !picker || !host || !card.getClientRects().length) return;
          model.current = picker;
          effort.current = seat.querySelector(".dsh-claude-effort-btn");
          setTarget(host);
        };
        locate();
        const events = ["pointerover", "pointerdown", "focusin", "click"];
        for (const name of events) card.addEventListener(name, locate, true);
        return () => {
          for (const name of events) card.removeEventListener(name, locate, true);
        };
      }, []);
      return React.createElement(
        React.Fragment,
        null,
        React.createElement("span", { ref: anchor, hidden: true, className: "cw-theme-anchor" }, React.createElement("style", null, composerStyle)),
        target && portal(React.createElement(Panel, {
          ...props,
          openModels: open,
          locked: props.locked || !!model.current?.disabled || !!effort.current?.disabled
        }), target)
      );
    };
  }

  // src/client/power.ts
  var zhLevels = { off: "关闭", none: "无", minimal: "极低", low: "轻度", medium: "中", high: "高", xhigh: "极高", max: "Max" };
  var infinity = "M12 12c-2.2-2.7-3.5-4.4-5.9-4.4a4.4 4.4 0 1 0 0 8.8c4.2 0 7.6-8.8 11.8-8.8a4.4 4.4 0 1 1 0 8.8c-2.4 0-3.7-1.7-5.9-4.4Z";
  function readSelection(snapshot, choice, zh, modelEffort) {
    const state = record(snapshot);
    const current = record(state.current);
    const group = Array.isArray(state.groups) && state.groups.find((g) => record(g).id === choice.provider);
    const models = record(group).models;
    const model = record(Array.isArray(models) && models.find((m) => record(m).id === choice.model));
    const name = validId(model.name) ? model.name : choice.model;
    const reasoning = record(model.reasoning);
    const levels = (Array.isArray(reasoning.efforts) ? reasoning.efforts : []).flatMap((e) => {
      if (!isRecord(e) || !validId(e.id)) return [];
      const label = zh && Object.hasOwn(zhLevels, e.id) ? zhLevels[e.id] : validId(e.name) ? e.name : e.id;
      return [{ id: e.id, label }];
    });
    const standard = modelEffort ?? (validId(reasoning.defaultEffort) ? reasoning.defaultEffort : void 0);
    const overridden = validId(current.reasoningEffort);
    const id = current.reasoningEffort ?? standard;
    return {
      name,
      levels,
      standard,
      overridden,
      hasReasoning: isRecord(model.reasoning),
      index: levels.findIndex((level) => level.id === id),
      busy: !!state.pending || state.status === "selecting" || state.routable === false
    };
  }
  function nativePicker(root) {
    const menu = root.closest('[role="menu"]');
    const label = menu?.querySelector(':scope > button[role="menuitem"] [data-provider-id][data-model-id]');
    const button = label?.closest("button");
    if (!menu || !button) return;
    return { menu, button };
  }
  function navigate(menu) {
    const trigger = menu.id ? document.querySelector(`button[aria-controls="${CSS.escape(menu.id)}"]`) : null;
    const handle = (event) => {
      if (event.isComposing || event.defaultPrevented || event.target instanceof HTMLInputElement) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && !(event.key === "Tab" && !event.shiftKey && event.target === trigger)) return;
      const rows = [...menu.querySelectorAll('button[role],input[type="range"]')].filter((item) => !item.matches(":disabled") && item.getClientRects().length);
      if (!rows.length) return;
      event.preventDefault();
      event.stopPropagation();
      const index = rows.findIndex((item) => item === document.activeElement);
      const next = event.key === "ArrowUp" ? index < 0 ? rows.length - 1 : index - 1 : index + 1;
      rows[(next + rows.length) % rows.length].focus();
    };
    menu.addEventListener("keydown", handle);
    trigger?.addEventListener("keydown", handle);
    return () => {
      menu.removeEventListener("keydown", handle);
      trigger?.removeEventListener("keydown", handle);
    };
  }
  var stars = Array.from({ length: 34 }, (_, i) => ({
    left: `${i * 0.618034 % 1 * 102 - 8 + Math.sin(i * 4) * 3}%`,
    top: `${(i * i * 13 + i * 19) % 85 + 5}%`,
    "--size": `${1 + i * 7 % 13 / 10}px`,
    "--speed": `${4.2 + i * 17 % 44 / 10}s`,
    "--offset": `-${1 + i * 31 % 83 / 10}s`,
    "--dx": `${10 + i * 29 % 37}px`,
    "--dy": `${i * 19 % 11 - 5}px`
  }));
  function createPowerPanel(React, chinese) {
    const { createElement: h, useState, useLayoutEffect, useRef } = React;
    const icon = (path, size, width = 1.85) => h("svg", {
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: width,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": true
    }, h("path", { d: path }));
    return function PowerPanel({ choice, snapshot, allowPersistent, modelEffort, active, locked, selectEffort, reportFailure, openModels }) {
      const zh = chinese();
      const { name, levels, index, standard, overridden, busy, hasReasoning } = readSelection(snapshot, choice, zh, modelEffort);
      const root = useRef(null);
      const row = useRef(null);
      const themeMenu = useRef(void 0);
      const resumeFocus = useRef(null);
      const [native, setNative] = useState();
      const [pending, setPending] = useState(false);
      const [preview, setPreview] = useState();
      const [pull, setPull] = useState();
      const [engaging, setEngaging] = useState(false);
      const [error, setError] = useState("");
      useLayoutEffect(() => {
        if (!root.current || openModels) return;
        const picker = nativePicker(root.current);
        if (!picker) {
          const menu = bindThemeMenu(root.current);
          themeMenu.current = menu;
          return () => {
            menu?.dispose();
            themeMenu.current = void 0;
          };
        }
        setNative(picker.button);
        return navigate(picker.menu);
      }, [openModels]);
      const blocked = busy || locked || pending || allowPersistent && active === void 0;
      useLayoutEffect(() => {
        if (blocked || !resumeFocus.current) return;
        if (root.current === document.activeElement) resumeFocus.current.focus({ preventScroll: true });
        resumeFocus.current = null;
      }, [blocked]);
      const shown = preview ?? index;
      const count = levels.length;
      const infinite = (active || engaging) && preview === void 0;
      const holding = pull === "hold";
      const label = infinite || holding ? "Persistent" : levels[shown]?.label ?? (zh ? "默认" : "Default");
      const reset = zh ? "恢复默认推理等级" : "Reset to default effort";
      const effort = zh ? "推理等级" : "Reasoning effort";
      const change = async (action) => {
        if (blocked) return;
        const focused = document.activeElement;
        if (native && focused instanceof HTMLElement && root.current?.contains(focused)) {
          resumeFocus.current = focused;
          root.current.focus({ preventScroll: true });
        }
        setError("");
        setPending(true);
        try {
          await action();
        } catch {
          const message = zh ? "无法切换，请检查模型设置。" : "Could not switch. Check model settings.";
          if (reportFailure) reportFailure(message);
          else setError(message);
        } finally {
          setPending(false);
          setPreview(void 0);
          setEngaging(false);
        }
      };
      const setPersistent = (enabled) => selectPersistent(choice.sessionId, choice.provider, choice.model, enabled);
      const choose = async (id) => {
        if (!selectEffort) return;
        themeMenu.current?.beforeSelect();
        const result = await selectEffort({ provider: choice.provider, model: choice.model, ...id ? { reasoningEffort: id } : {} });
        if (!result?.ok) throw Error(result?.error?.message ?? "Selection failed");
      };
      const selectLevel = (id) => change(async () => {
        if (id === void 0 ? overridden : levels[index]?.id !== id) await choose(id);
        if (active) await setPersistent(false);
      });
      const commit = (next) => {
        if (next === "persistent") {
          if (allowPersistent && !active && !blocked) {
            setEngaging(true);
            void change(() => setPersistent(true));
          }
          return;
        }
        if (blocked || !active && index === next || !levels[next]) {
          setPreview(void 0);
          return;
        }
        setPreview(next);
        void selectLevel(levels[next].id);
      };
      const disabled = blocked || !selectEffort || !count || !active && count === 1 && index === 0;
      const savingInPopup = !native && pending;
      const settle = useRef(commit);
      useLayoutEffect(() => {
        settle.current = commit;
      });
      useLayoutEffect(() => {
        if (!row.current || disabled) return;
        return bindSlider(row.current, {
          count,
          index,
          active: !!active,
          preview: setPreview,
          pull: allowPersistent ? setPull : void 0,
          commit: (next) => settle.current(next)
        });
      }, [disabled, count, index, active, allowPersistent]);
      const open = openModels ?? (native ? () => native.click() : void 0);
      const title = zh ? `切换模型：${name}` : `Change model: ${name}`;
      const fixed = !allowPersistent && (!count || count === 1 && levels[0].id === standard);
      const lock = zh ? "推理等级已锁定" : "Reasoning effort locked";
      const slider = h(
        "div",
        {
          className: "cw-rail",
          "data-paused": fixed || locked && !busy || !count || void 0,
          style: { "--cw-stop": infinite ? "calc(100% + var(--cw-dock))" : position(Math.max(0, shown), count) }
        },
        shown >= 0 && h("div", { className: "cw-fill" }),
        levels.map(({ id }, i) => h("span", {
          key: id,
          className: "cw-point",
          "data-lit": i < shown || void 0,
          style: { left: position(i, count) }
        })),
        count > 0 && h("span", { className: "cw-knob" }),
        allowPersistent && h("span", { className: "cw-sky", "aria-hidden": true }, (infinite || pull) && stars.map((style, key) => h("span", { key, className: "cw-star", style }))),
        h("input", {
          type: "range",
          min: 0,
          max: infinite ? count : Math.max(count - 1, 0),
          step: 1,
          disabled: disabled && !savingInPopup,
          "aria-disabled": savingInPopup || void 0,
          value: infinite ? count : Math.max(0, shown),
          "aria-label": effort,
          "aria-valuetext": label,
          onChange: (event) => commit(event.currentTarget.valueAsNumber),
          onPointerDown: (event) => {
            if (savingInPopup) event.preventDefault();
          },
          onKeyDown: (event) => {
            if (event.key.startsWith("Arrow") || ["Home", "End", "PageUp", "PageDown"].includes(event.key)) {
              if (savingInPopup) event.preventDefault();
              event.stopPropagation();
            }
          }
        })
      );
      return h(
        "div",
        {
          className: "cw-power",
          ref: root,
          tabIndex: native ? -1 : void 0,
          role: "group",
          "aria-label": effort,
          "aria-busy": pending,
          "data-infinite": infinite || void 0,
          "data-pull": pull,
          "data-surface": openModels ? "effort" : native ? "native" : "inline",
          "data-efforts": hasReasoning ? "" : void 0
        },
        h("style", null, powerStyle),
        h("div", { className: "cw-title", "aria-live": "polite", title: label }, h("span", { key: label }, label)),
        h(
          open ? "button" : "div",
          {
            className: "cw-model",
            title: name,
            ...open ? { type: "button", role: "menuitem", "aria-label": title, disabled: locked || pending, onClick: open } : {}
          },
          h("span", null, name),
          open && icon("M9 5l7 7-7 7", 10, 2.5)
        ),
        fixed || locked && !busy ? h(
          "span",
          { className: "cw-lock", role: "img", title: lock, "aria-label": lock },
          icon("M6 10h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3", 16)
        ) : h("button", {
          className: "cw-reset",
          type: "button",
          role: "menuitem",
          title: reset,
          "aria-label": reset,
          disabled: blocked || !active && !overridden,
          onClick: () => selectLevel()
        }, icon("M3.5 4.5v6h6 M4 10a8.5 8.5 0 1 1 1.5 7.4", 16)),
        (count > 0 || allowPersistent) && h(
          "div",
          { className: "cw-row", ref: row },
          slider,
          allowPersistent && h("button", {
            className: "cw-infinity",
            type: "button",
            role: "switch",
            "aria-label": "Persistent",
            "aria-checked": active === true,
            disabled: blocked,
            onClick: () => change(() => setPersistent(!active))
          }, h(
            "svg",
            {
              viewBox: "0 0 24 24",
              width: 17,
              height: 17,
              fill: "none",
              stroke: "currentColor",
              strokeWidth: 1.6,
              strokeLinecap: "round",
              "aria-hidden": true
            },
            h("path", { d: infinity }),
            holding && h("path", { d: infinity, className: "cw-charge", pathLength: 1 })
          ))
        ),
        error && h("div", { className: "cw-error", role: "alert" }, error)
      );
    };
  }

  // src/client/persistent.ts
  function modelSeats(provider) {
    const seats = [];
    for (const row of provider.querySelectorAll('[data-row-key] > div[data-expanded="true"]')) {
      const id = row.querySelector(':scope > label > input[type="text"][aria-label]');
      const target = row.querySelector('input[inputmode="numeric"]')?.closest("label")?.parentElement;
      if (!id || !target || target.parentElement !== row) continue;
      const model = id.value;
      const inputs = target.querySelector(':scope > fieldset > legend + div:has(input[type="checkbox"])');
      seats.push({
        target,
        inputs,
        model,
        disabled: id.disabled || !validId(model),
        key: JSON.stringify([row.parentElement?.dataset.rowKey, model])
      });
    }
    return seats;
  }
  var persistentStyles = `
.dsh-codex-model {
  grid-column:1 / -1; min-width:0; display:grid; gap:6px; padding-top:12px;
  border-top:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-interactive-bg-hover));
  color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px;
}
li:has(option[value="openai-responses"]:not(:checked)) :is(.dsh-codex-model,[data-cw-video-setting]) { display:none }
.dsh-codex-model .heading { display:flex; align-items:center; gap:6px; min-height:28px }
.dsh-codex-model .toggle { margin-inline-start:auto; padding:3px 0 3px 12px; background:none; border:0; cursor:pointer }
.dsh-codex-model [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-model button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px }
.dsh-codex-model button:disabled { cursor:default; opacity:.5 }
.dsh-codex-toggle {
  display:flex; flex:none; align-items:center; width:36px; height:20px; padding:2px; box-sizing:border-box;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:99px; corner-shape:round;
}
.dsh-codex-toggle::before { content:""; background:var(--dsw-alias-label-primary-foreground); width:16px; height:16px; border-radius:50%; corner-shape:round }
[aria-checked=false] > .dsh-codex-toggle::before { background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground)) }
[aria-checked=true] > .dsh-codex-toggle { justify-content:flex-end; background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill)) }
`;
  var modeKey = ({ sessionId, provider, model }) => new URLSearchParams({ sessionId, provider, model }).toString();
  function createPersistentControls(React, chinese, portal) {
    const { createElement: h, useSyncExternalStore } = React;
    const Power = createPowerPanel(React, chinese);
    const ThemeBridge = createThemeBridge(React, portal, Option);
    const modes = /* @__PURE__ */ new Map();
    const listeners = /* @__PURE__ */ new Set();
    function subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
    function update(query, active) {
      if (modes.get(query) === active) return;
      if (active === void 0) modes.delete(query);
      else modes.set(query, active);
      for (const listener of listeners) listener();
    }
    function useMode(query) {
      return useSyncExternalStore(subscribe, () => modes.get(query));
    }
    function ModelSwitch({ checked, disabled, change, error }) {
      const name = chinese() ? "Persistent 模式" : "Persistent mode";
      return h(
        "div",
        { className: "dsh-codex-model" },
        h(
          "div",
          { className: "heading" },
          name,
          h("button", {
            type: "button",
            role: "switch",
            className: "toggle",
            "aria-label": name,
            "aria-checked": checked,
            disabled,
            onClick: change
          }, h("span", { className: "dsh-codex-toggle", "aria-hidden": true }))
        ),
        error && h("div", { role: "alert" }, error)
      );
    }
    function Option(props) {
      const active = useMode(modeKey(props.choice));
      return h(Power, { ...props, active: props.allowPersistent ? active : false });
    }
    function Caption() {
      return h("span", { className: "cw-persistent-on", title: "Persistent", "aria-label": "Persistent", style: { marginInlineStart: 4, fontSize: 15 } }, "∞");
    }
    return { ModelSwitch, Option, ThemeBridge, Caption, useMode, update };
  }

  // src/client/model-settings.ts
  var modelSettingsStyles = `
.dsh-codex-settings {
  display:grid; grid-column:1 / -1; gap:8px; min-width:0; container-type:inline-size;
  padding-top:12px; border-top:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-interactive-bg-hover));
  color:var(--dsw-alias-label-secondary); font-size:12px; line-height:18px;
}
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-settings { display:none }
.dsh-codex-settings .cw-model-head, .dsh-codex-settings .cw-model-label { display:flex; align-items:center; overflow-wrap:anywhere }
.dsh-codex-settings .cw-model-head { justify-content:space-between; gap:8px; color:var(--dsw-alias-label-primary); font-size:13px; font-weight:500 }
.dsh-codex-settings .cw-model-fields { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); align-items:start; gap:8px 20px }
.dsh-codex-settings .cw-model-field { display:grid; grid-template-columns:minmax(0, 1fr) 112px; align-items:center; gap:4px 6px }
.dsh-codex-settings button {
  display:inline-grid; place-items:center; flex:none; min-height:28px; padding:0 6px; font:inherit; cursor:pointer;
  border:0; border-radius:var(--dsw-radius-sm, 6px); color:inherit; background:none;
}
.dsh-codex-settings .cw-model-head button { color:var(--dsw-alias-label-tertiary); font-size:12px; font-weight:400 }
.dsh-codex-settings button:is(:hover,[aria-expanded=true]):not(:disabled) {
  background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-primary);
}
.dsh-codex-settings select {
  box-sizing:border-box; width:100%; min-width:0; padding:4px 6px; min-height:30px;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1, transparent); font:inherit; cursor:pointer;
  border:1px solid var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:var(--dsw-radius-sm, 6px);
}
.dsh-codex-settings :disabled { cursor:default; opacity:.5 }
.dsh-codex-settings :is(button,select):focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
.dsh-codex-settings [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-settings [role=note] {
  grid-column:1 / -1; padding:8px 10px; overflow-wrap:anywhere; border-radius:var(--dsw-radius-md, 10px);
  background:var(--dsw-alias-interactive-bg-hover);
}
@container (max-width: 550px) {
  .dsh-codex-settings .cw-model-fields { grid-template-columns:minmax(0, 1fr) }
}
@container (max-width: 250px) {
  .dsh-codex-settings .cw-model-field { grid-template-columns:minmax(0, 1fr) }
}
@media (pointer:coarse) {
  .dsh-codex-settings button { min-height:36px; padding:0 10px }
  .dsh-codex-settings select { min-height:36px; font-size:16px }
}`;
  function createModelSettings(React) {
    const h = React.createElement;
    return function ModelSettingsControl({ zh, value, efforts, changed, disabled, error, change, reset }) {
      const [expanded, setExpanded] = React.useState(false);
      const id = React.useId();
      const helpId = id + "-lite-help";
      const help = zh ? "Responses Lite说明" : "Responses Lite guide";
      const guide = zh ? "第三方模型和 GPT-5.5 选禁用。GPT-5.6、GPT-6 系列（含 GPT-6.3 Astra）和 Daybreak 选启用。" : "Off for third-party models and GPT-5.5. On for GPT-5.6, the GPT-6 family (including GPT-6.3 Astra) and Daybreak.";
      const title = zh ? "Codex 设置" : "Codex settings";
      const unspecified = zh ? "不指定" : "Unspecified";
      const field = (key, label, current, options, names, update, unavailable = false) => {
        const inputId = id + "-" + key;
        const lite = key === "responsesLite";
        return h(
          "div",
          { className: "cw-model-field" },
          h(
            "span",
            { className: "cw-model-label" },
            h("label", { htmlFor: inputId }, label),
            lite && h("button", {
              type: "button",
              "aria-label": help,
              "aria-expanded": expanded,
              "aria-controls": helpId,
              onClick: () => setExpanded(!expanded)
            }, h(
              "svg",
              { width: 16, height: 16, viewBox: "0 0 20 20", fill: "none", "aria-hidden": true },
              h("circle", { cx: 10, cy: 10, r: 8, stroke: "currentColor", strokeWidth: 1.5 }),
              h("path", { d: "M10 5.8v5", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" }),
              h("circle", { cx: 10, cy: 14, r: 1, fill: "currentColor" })
            ))
          ),
          h("select", {
            id: inputId,
            "aria-label": label,
            "aria-describedby": lite && expanded ? helpId : void 0,
            value: current,
            disabled: disabled || unavailable,
            onChange: (event) => {
              const next = options.find((option) => option === event.currentTarget.value);
              if (!disabled && !unavailable && next !== void 0 && next !== current) update(next);
            }
          }, options.map((option) => h("option", { key: option, value: option }, names[option]))),
          lite && h("div", { id: helpId, hidden: !expanded, role: "note", "aria-label": help }, expanded && guide)
        );
      };
      return h(
        "div",
        {
          className: "dsh-codex-settings",
          role: "group",
          "aria-label": title,
          onKeyDown: (event) => {
            if (expanded && event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setExpanded(false);
            }
          }
        },
        h(
          "div",
          { className: "cw-model-head" },
          title,
          h("button", { type: "button", disabled: disabled || !changed, onClick: reset }, zh ? "恢复模型默认" : "Reset model defaults")
        ),
        h(
          "div",
          { className: "cw-model-fields" },
          field(
            "responsesLite",
            "Responses Lite",
            value.responsesLite ? "on" : "off",
            ["off", "on"],
            { off: zh ? "禁用" : "Off", on: zh ? "启用" : "On" },
            (next) => change({ responsesLite: next === "on" })
          ),
          field(
            "fast",
            zh ? "加速模式" : "Speed",
            value.fast,
            FAST_MODES,
            { disabled: zh ? "禁用" : "Off", fast: "Fast", ultrafast: "Ultrafast" },
            (fast) => change({ fast })
          ),
          field(
            "effort",
            zh ? "默认推理强度" : "Default reasoning effort",
            value.effort,
            ["default", ...efforts],
            {
              default: unspecified,
              none: zh ? "无" : "None",
              minimal: zh ? "极低" : "Minimal",
              low: zh ? "低" : "Low",
              medium: zh ? "中" : "Medium",
              high: zh ? "高" : "High",
              xhigh: zh ? "极高" : "Extra high",
              max: "Max",
              ultra: "Ultra"
            },
            (effort) => change({ effort }),
            !efforts.length
          ),
          field(
            "summary",
            zh ? "推理摘要" : "Reasoning summary",
            value.summary,
            ["auto", "none", "concise", "detailed"],
            { auto: zh ? "自动" : "Auto", none: zh ? "关闭" : "Off", concise: zh ? "简短" : "Concise", detailed: zh ? "详细" : "Detailed" },
            (summary) => change({ summary }),
            !efforts.length
          ),
          field(
            "verbosity",
            zh ? "输出详略" : "Output verbosity",
            value.verbosity,
            ["default", "low", "medium", "high"],
            { default: unspecified, low: zh ? "简短" : "Concise", medium: zh ? "适中" : "Medium", high: zh ? "详细" : "Detailed" },
            (verbosity) => change({ verbosity })
          )
        ),
        error && h("div", { role: "alert" }, error)
      );
    };
  }

  // src/client/progress.ts
  function registerProgress(slots, React, chinese, useRemoteEnabled) {
    if (typeof slots?.entriesOfSlot !== "function") return;
    const name = "conversation.chat.node";
    for (const key of ["compaction", "manual-compaction"]) {
      slots.inject(name, () => {
        let stop;
        function mount() {
          const entry = slots.entriesOfSlot(name).find((row) => row.options.key === key);
          if (!entry || entry.locale !== "chat" || (entry.options.priority ?? 0) !== 0) return;
          stop?.();
          stop = slots.register({ name, key, priority: -1, locale: entry.locale, inject: entry.inject }, (props) => {
            const { sessionId, node: { id, data }, t } = props;
            const running = key === "compaction" ? data.kind === "compaction-progress" && data.status === "running" : data.command?.outcome === null && data.compaction === null;
            const provider = useRemoteEnabled(running ? sessionId : void 0);
            const query = provider && sessionId && id ? new URLSearchParams({ sessionId, provider, compaction: id }).toString() : null;
            const [remote, setRemote] = React.useState("");
            React.useEffect(() => {
              if (!query) return;
              const stream = new EventSource(STATE_ROUTE + "?" + query);
              stream.onmessage = (event) => setRemote(event.data === "true" ? query : "");
              stream.onerror = () => setRemote("");
              return () => stream.close();
            }, [query]);
            const translate = (label, params) => label === "message.compaction.running" ? chinese() ? "远程压缩进行中..." : "Remote compaction in progress" : t(label, params);
            return React.createElement(entry.component, query && remote === query ? { ...props, t: translate } : props);
          });
        }
        mount();
        stop ??= slots.subscribe(name, mount);
        return () => stop?.();
      });
    }
  }

  // src/client/video-setting.ts
  function videoCheckbox(React, inputs, zh, checked, disabled, change) {
    const h = React.createElement;
    const label = inputs.querySelector("label");
    const control = label?.firstElementChild;
    return h(
      "label",
      { className: label?.className, "data-cw-video-setting": "" },
      h(
        "span",
        { className: control?.className },
        h("input", { type: "checkbox", checked, disabled, onChange: change }),
        h(
          "span",
          { className: control?.children[1]?.className, "aria-hidden": true },
          h(
            "svg",
            { width: 12, height: 12, viewBox: "0 0 12 12" },
            h("path", { d: "M2 6l3 3 5-6", stroke: "currentColor", strokeWidth: 1.6, fill: "none" })
          )
        ),
        h("span", { className: control?.children[2]?.className, "aria-hidden": true })
      ),
      h("span", null, zh ? "视频" : "Video")
    );
  }
  function videoBadgeStyle(rows) {
    const selectors = rows.flatMap((row) => {
      return Object.keys(row.videoModels ?? {}).filter((model) => allowsVideo(row, model)).map((model) => `[role="menuitemradio"] [data-provider-id="${CSS.escape(row.provider)}"][data-model-id="${CSS.escape(model)}"]::after`);
    });
    if (!selectors.length) return "";
    return `${selectors.join(",")} {
    content:""; display:inline-block; vertical-align:middle; width:14px; height:12px; margin-inline-start:6px;
    background:currentColor; opacity:.72;
    mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 12'%3E%3Crect x='1' y='1' width='9' height='10' rx='2'/%3E%3Cpath d='M11 4L15 1V11L11 8Z'/%3E%3C/svg%3E") center / contain no-repeat;
  }`;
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

  // src/client/video-submit.ts
  function hasSink(value) {
    return typeof record(value).sendSession === "function" && typeof record(value).resolveDraftAttachments === "function";
  }
  function registerVideoSubmit(ctx, chinese, providers) {
    const controller = ctx.get?.("conversation");
    if (!hasSink(controller)) return;
    const send = controller.sendSession;
    ctx.effect(() => decorate(controller, "sendSession", async function(...args) {
      const [session, , ids, , signal] = args;
      if (!ids.length) return send.apply(this, args);
      const { directory } = sessionDirectory(ctx, session.sessionId);
      const selected = () => record(record(directory?.getSnapshot()).current);
      const { provider } = selected();
      if (!providers().some((row2) => row2.enabled && row2.provider === provider)) return send.apply(this, args);
      const videos = this.resolveDraftAttachments(ids).flatMap((value) => {
        const entry = record(value);
        const file = record(entry.file);
        return entry.kind === "file" && typeof file.name === "string" && videoType(file.name) ? [file] : [];
      });
      if (!videos.length) return send.apply(this, args);
      const rows = await request({ signal });
      signal.throwIfAborted();
      const current = selected();
      const { model } = current;
      const row = rows.find((row2) => row2.provider === provider);
      if (!row?.enabled || current.provider !== provider) return send.apply(this, args);
      if (!validId(model) || !allowsVideo(row, model)) {
        return { kind: "error", text: chinese() ? "当前模型不支持视频，请切换支持视频的模型" : "The current model does not support videos; switch to a model that does" };
      }
      if (videos.some((file) => typeof file.size === "number" && (!file.size || file.size > VIDEO_MAX_BYTES))) {
        return { kind: "error", text: chinese() ? "视频不能为空或超过 512 MB" : "Videos must be nonempty and at most 512 MB" };
      }
      return send.apply(this, args);
    }), "codex-ws: validate videos at the conversation sink");
  }

  // src/client/steering.ts
  var STEERING_BRIDGE = Symbol.for("dsh.codex-ws.steering.v1");
  var STEERING_BRIDGE_EVENT = "dsh-codex-ws:steering-bridge-v1";
  function createSteeringBridge(open = (url) => new EventSource(url)) {
    const rooms = /* @__PURE__ */ new Map();
    let disposed = false;
    function publish(room) {
      const pending = [...room.optimistic].map((requestId) => Object.freeze({ requestId, kind: "realtime" }));
      const snapshot = room.host && Object.freeze({
        active: room.host.active,
        items: Object.freeze([...room.host.items, ...pending])
      });
      if (JSON.stringify(room.snapshot) === JSON.stringify(snapshot)) return;
      room.snapshot = snapshot;
      for (const notify of room.listeners) {
        try {
          notify();
        } catch {
        }
      }
    }
    function watch(sessionId, room) {
      try {
        const stream = open(STATE_ROUTE + "?" + new URLSearchParams({ steering: "1", sessionId }));
        room.stream = stream;
        stream.onmessage = ({ data }) => {
          if (room.stream !== stream) return;
          try {
            const { active, items } = record(JSON.parse(data));
            if (typeof active !== "boolean" || !Array.isArray(items)) return;
            const safe = items.flatMap((value) => {
              const { messageId, requestId, kind } = record(value);
              return validId(messageId) && (kind === "realtime" || kind === "fallback") ? [Object.freeze({ messageId, ...validId(requestId) ? { requestId } : {}, kind })] : [];
            });
            for (const item of safe) if (item.requestId) room.optimistic.delete(item.requestId);
            if (!active) room.optimistic.clear();
            room.host = { active, items: safe };
            publish(room);
          } catch {
          }
        };
        stream.onerror = () => {
          if (room.stream !== stream) return;
          room.host = void 0;
          room.optimistic.clear();
          publish(room);
        };
      } catch {
      }
    }
    function release(sessionId, room) {
      const stream = room.stream;
      room.stream = void 0;
      stream?.close();
      rooms.delete(sessionId);
      room.host = void 0;
      room.optimistic.clear();
      publish(room);
    }
    const bridge = Object.freeze({
      getSnapshot: (sessionId) => rooms.get(sessionId)?.snapshot,
      subscribe(sessionId, listener) {
        if (disposed || !validId(sessionId)) return () => {
        };
        let room = rooms.get(sessionId);
        if (!room) {
          room = { listeners: /* @__PURE__ */ new Set(), optimistic: /* @__PURE__ */ new Set() };
          rooms.set(sessionId, room);
        }
        const current = room;
        current.listeners.add(listener);
        if (!current.stream) watch(sessionId, current);
        return () => {
          current.listeners.delete(listener);
          if (!current.listeners.size && rooms.get(sessionId) === current) release(sessionId, current);
        };
      }
    });
    return {
      bridge,
      start(sessionId, requestId) {
        const room = rooms.get(sessionId);
        if (!room?.host?.active || !validId(requestId) || room.optimistic.size >= 16) return;
        room.optimistic.add(requestId);
        publish(room);
        return () => {
          if (room.optimistic.delete(requestId)) publish(room);
        };
      },
      dispose() {
        disposed = true;
        for (const [sessionId, room] of rooms) release(sessionId, room);
      }
    };
  }
  function bindSteeringSubmit(controller, state) {
    const send = controller?.sendSession;
    if (!controller || typeof send !== "function") return;
    return decorate(controller, "sendSession", async function(...args) {
      const [session, text, attachments, mode, signal, accept] = args;
      if (mode !== "steer" || !text.trim() || attachments.length || signal?.aborted || typeof session.beginSubmission !== "function" || !state.bridge.getSnapshot(session.sessionId)?.active) {
        return send.apply(this, args);
      }
      let abandon;
      const wrapped = new Proxy(session, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          if (key !== "beginSubmission") return value.bind(target);
          return (...params) => {
            const input = value.apply(target, params);
            const { requestId } = record(input);
            if (validId(requestId)) abandon = state.start(session.sessionId, requestId);
            return input;
          };
        }
      });
      try {
        const outcome = await send.call(this, wrapped, text, attachments, mode, signal, accept);
        if (record(outcome).kind !== "success") abandon?.();
        return outcome;
      } catch (error) {
        abandon?.();
        throw error;
      }
    });
  }
  function registerSteeringBridge(ctx) {
    ctx.effect(() => {
      const state = createSteeringBridge();
      Reflect.set(window, STEERING_BRIDGE, state.bridge);
      const changed = () => window.dispatchEvent?.(new Event(STEERING_BRIDGE_EVENT));
      const restore = bindSteeringSubmit(ctx.get?.("conversation"), state);
      changed();
      return () => {
        restore?.();
        if (Reflect.get(window, STEERING_BRIDGE) === state.bridge) {
          Reflect.deleteProperty(window, STEERING_BRIDGE);
          changed();
        }
        state.dispose();
      };
    }, "codex-ws: publish session steering state");
  }

  // src/client/video-card.ts
  function timeLabel(value) {
    const seconds = Math.max(0, Math.floor(value));
    const two = (x) => String(x).padStart(2, "0");
    const minutes = Math.floor(seconds / 60);
    return (minutes >= 60 ? `${Math.floor(minutes / 60)}:` : "") + two(minutes % 60) + ":" + two(seconds % 60);
  }
  var videoStyles = `
/* Claude reserves space for tall image previews on both wrappers. Keep that
   space for mixed image rails, but let rows of file cards size to their content. */
body[data-dsh-claude-style] [data-composer-card] .cw-video-files ~ div:has(> div > [role="group"]) {
  min-height:0 !important; padding-block:10px 2px !important;
}
body[data-dsh-claude-style] [data-composer-card] .cw-video-files ~ div > div > [role="group"] { min-height:0 !important }
/* Only replace the glyph and details of a ready card. DSH owns rail order, retry, progress and remove. */
:is(div,span):has(> .cw-video) > :is(:first-child,:nth-child(2)):not(.cw-video) { display:none }
.cw-video { display:flex; gap:10px; align-items:center; padding:0; min-width:0; flex:1; background:none; border:0;
  color:inherit; cursor:pointer; font:inherit; text-align:start; border-radius:8px; overflow:hidden }
.cw-video:focus-visible, .cw-ref:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px }
.cw-cover { position:relative; display:grid; flex:none; place-items:center; width:56px; height:42px; overflow:hidden;
  background:var(--dsw-alias-interactive-bg-hover); border-radius:7px }
.cw-cover video { width:100%; height:100%; object-fit:cover; position:absolute; inset:0; pointer-events:none }
.cw-cover svg { position:relative; width:22px; height:22px; color:var(--dsw-alias-button-primary-fill); border-radius:50%;
  background:var(--dsw-alias-label-primary-foreground); opacity:.92 }
.cw-video-copy { display:grid; min-width:0; gap:3px; padding-inline-end:4px; color:var(--dsw-alias-label-primary); line-height:18px; font-size:13px }
.cw-video-copy > span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.cw-video-copy > span + span { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:16px }
.cw-player { background:var(--dsw-alias-button-contrast-fill); border:none; padding:0; border-radius:12px; max-width:94vw; max-height:92dvh; overflow:hidden }
.cw-player::backdrop { background:color-mix(in srgb, var(--dsw-alias-label-primary) 45%, transparent) }
.cw-player video { display:block; max-width:94vw; max-height:90dvh; width:min(900px,94vw) }
.cw-player button { position:absolute; top:10px; right:10px; width:32px; height:32px; padding:0; border:none;
  border-radius:50%; cursor:pointer; font-size:21px; color:var(--dsw-alias-label-primary-foreground); background:var(--dsw-alias-button-primary-fill) }
.cw-ref { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; border:0; border-radius:8px; cursor:pointer;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-interactive-bg-hover); font:inherit; font-size:12px; padding:5px 9px }
.cw-ref:disabled { cursor:wait; color:var(--dsw-alias-label-secondary) }
.cw-video-reads { font-size:12px; line-height:20px; color:var(--dsw-alias-label-secondary); min-width:0 }
.cw-video-reads summary { cursor:pointer }
.cw-video-reads button { border:0; background:none; color:var(--dsw-alias-state-business-primary); font:inherit; cursor:pointer; padding:2px 6px }
[data-chat-node-key]:has(> .cw-seek) { position:relative }
.cw-seek { position:absolute; cursor:pointer; background:transparent; border:0; padding:0; border-bottom:1px dotted var(--dsw-alias-state-business-primary) }
.cw-seek:hover { background:var(--dsw-alias-interactive-bg-hover) }
`;
  function createVideoCard(React, chinese) {
    const { createElement: h, useState, useRef, useEffect } = React;
    function Player({ name, src, start, close }) {
      const ref = useRef(null);
      useEffect(() => {
        const dialog = ref.current;
        dialog.showModal();
        return () => {
          dialog.close();
        };
      }, []);
      return h(
        "dialog",
        {
          ref,
          className: "cw-player",
          "aria-label": name,
          onClose: close,
          onClick: (e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) close();
          },
          onKeyDown: (e) => {
            e.stopPropagation();
          }
        },
        h("video", {
          src,
          controls: true,
          autoPlay: true,
          playsInline: true,
          onLoadedMetadata: (e) => {
            if (start > 0) e.currentTarget.currentTime = Math.min(start, e.currentTarget.duration);
          }
        }),
        h("button", { type: "button", onClick: close, "aria-label": chinese() ? "关闭" : "Close" }, "×")
      );
    }
    function Card({ name, source, size }) {
      const [url, setURL] = useState("");
      const [duration, setDuration] = useState(0);
      const [start, setStart] = useState(null);
      useEffect(() => {
        setDuration(0);
        if (typeof source === "string") {
          setURL(source);
          return;
        }
        const object = URL.createObjectURL(source);
        setURL(object);
        return () => URL.revokeObjectURL(object);
      }, [source]);
      return h(
        React.Fragment,
        null,
        h(
          "button",
          {
            type: "button",
            className: "cw-video",
            title: name,
            disabled: !url,
            "aria-label": (chinese() ? "播放 " : "Play ") + name,
            onClick: (e) => {
              e.stopPropagation();
              setStart(0);
            }
          },
          h(
            "span",
            { className: "cw-cover", "aria-hidden": true },
            url && h("video", {
              src: url + "#t=0.05",
              preload: "metadata",
              playsInline: true,
              muted: true,
              onLoadedMetadata: (e) => {
                const seconds = e.currentTarget.duration;
                if (Number.isFinite(seconds)) setDuration(seconds);
              }
            }),
            h("svg", { viewBox: "0 0 24 24" }, h("path", { d: "M9 6L19 12L9 18Z", fill: "currentColor" }))
          ),
          h(
            "span",
            { className: "cw-video-copy" },
            h("span", null, name),
            h("span", null, [duration ? timeLabel(duration) : "", size].filter(Boolean).join(" · "))
          )
        ),
        start !== null && url && h(Player, { name, src: url, start, close: () => setStart(null) })
      );
    }
    return { Card, Player };
  }

  // src/client/video-timeline.ts
  function readsFor(ctx, { sessionId, seq, turn }) {
    const entries = ctx.sessions?.binding(sessionId)?.eventSource.getSnapshot().entries;
    if (!entries || !turn.start) return [];
    const reads = [];
    let lo = 0, hi = entries.length;
    while (lo < hi) {
      const mid = lo + hi >>> 1;
      if (entries[mid].event.seq < turn.start.seq) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < entries.length && entries[i].event.seq <= seq; ++i) {
      const event = entries[i].event;
      if (event.type !== "assistant/message") continue;
      const message = record(record(event.data).message);
      const replay = record(record(message.source).replayState);
      const ranges = record(replay.response).codexWsVideoReads;
      if (Array.isArray(ranges)) reads.push(...ranges.filter(isVideoRead));
    }
    return reads;
  }
  function timestamps(row) {
    const origin = row.getBoundingClientRect();
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const items = [];
    for (let node = walker.nextNode(); node && items.length < 100; node = walker.nextNode()) {
      if (!node.parentElement?.closest("p, li, td, blockquote, h1, h2, h3, h4") || node.parentElement.closest("code, pre, a, button, [hidden]")) continue;
      for (const match of (node.nodeValue ?? "").matchAll(/(?<![\d:])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?![\d:])/g)) {
        const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        for (const box of range.getClientRects()) {
          if (box.width && box.height) items.push({
            row,
            seconds,
            label: match[0],
            left: box.left - origin.left,
            top: box.top - origin.top,
            width: box.width,
            height: box.height
          });
        }
      }
    }
    return items;
  }
  function registerVideoTimeline(ctx, React, chinese, portal, Player, useEnabled) {
    const { createElement: h, useLayoutEffect, useRef, useMemo, useState } = React;
    function Timeline(props) {
      const { sessionId, seq, turn } = props;
      const reads = useMemo(() => readsFor(ctx, props), [sessionId, seq, turn.start?.seq]);
      const anchor = useRef(null);
      const [seeks, setSeeks] = useState([]);
      const [player, setPlayer] = useState(null);
      useLayoutEffect(() => {
        const parent = anchor.current?.closest("[data-chat-node-key]")?.parentElement;
        if (!parent || !reads.length) return;
        const rows = parent.querySelectorAll(`[data-chat-turn="${turn.turn}"][data-chat-flow-kind="assistant-step"]`);
        const row = Array.from(rows).reverse().find((element) => element.querySelector("p, li, td"));
        if (!row) return;
        const update = () => setSeeks(timestamps(row));
        const resize = new ResizeObserver(update);
        resize.observe(row);
        return () => resize.disconnect();
      }, [turn.turn, reads]);
      if (!reads.length) return null;
      const multiple = reads.some((read) => read.message !== reads[0].message || read.index !== reads[0].index);
      return h(
        React.Fragment,
        null,
        h(
          "details",
          { className: "cw-video-reads", ref: anchor },
          h("summary", null, chinese() ? `查看了 ${reads.length} 个视频片段` : `Video segments: ${reads.length}`),
          reads.map((r, i) => h(
            "button",
            { type: "button", key: i, title: r.name, onClick: () => setPlayer(r) },
            (multiple ? r.name + " " : "") + timeLabel(r.start) + " – " + timeLabel(r.end)
          ))
        ),
        seeks.map(({ row, seconds, label, ...style }, index) => {
          const read = reads.find((item) => item.start <= seconds && seconds < item.end) ?? reads[0];
          return portal(h("button", {
            type: "button",
            className: "cw-seek",
            style,
            "aria-label": read.name + " " + label,
            onClick: () => setPlayer({ ...read, start: seconds })
          }), row, String(index));
        }),
        player && h(Player, {
          name: player.name,
          start: player.start,
          close: () => setPlayer(null),
          src: "codex-ws/video?" + new URLSearchParams({ sessionId, message: player.message, index: String(player.index) })
        })
      );
    }
    const name = "conversation.chat.turnTail";
    ctx.slots.inject(name, () => ctx.slots.register(
      { name, id: "codex-ws-video-reads", order: 90 },
      (props) => useEnabled(props.sessionId) ? h(Timeline, props) : null
    ));
  }

  // src/client/video-reference.ts
  function videoPaths(occurrences) {
    const paths = /* @__PURE__ */ new Set();
    for (const entry of occurrences) {
      const { source, ref, appearance, invalid } = record(entry);
      if (invalid || source !== "reference" || appearance !== "file" || typeof ref !== "string" || !ref.startsWith("@")) continue;
      const path = ref.startsWith('@"') && ref.endsWith('"') ? ref.slice(2, -1) : ref.slice(1);
      if (videoType(path)) paths.add(path);
    }
    return [...paths];
  }
  var windowsAbsolute = /^(?:[A-Za-z]:[/\\]|\\\\)/;
  var absolute = (path) => path.startsWith("/") || windowsAbsolute.test(path);
  function readLocation(ctx, sessionId, path) {
    const wire = ctx.typert.remotes.get("workspaceFiles/readBytes")?.parameters[1]?.wire;
    if (wire === "path") return path;
    if (wire !== "location") throw Error("unavailable");
    const session = ctx.sessions?.binding(sessionId)?.session;
    if (!session) throw Error("unavailable");
    const { id: hostId } = record(session.projections.faceOf("workingDirectoryHost").getSnapshot());
    if (!absolute(path)) {
      const cwd = session.executionWorkingDirectory();
      if (!cwd || !absolute(cwd)) throw Error("unavailable");
      const separator = windowsAbsolute.test(cwd) && cwd.includes("\\") ? "\\" : "/";
      path = cwd.replace(/[/\\]+$/, "") + separator + path.replace(/^(?:\.?[/\\])+/, "");
    }
    return typeof hostId === "string" && hostId ? { path, hostId } : { path };
  }
  async function readVideoReference(ctx, sessionId, path, signal) {
    const files = ctx.remote.workspaceFiles;
    const type = videoType(path);
    const name = path.split(/[\\/]/).at(-1);
    if (!type || !name || !files?.readBytes) throw Error("unavailable");
    const location = readLocation(ctx, sessionId, path);
    const parts = [];
    let offset = 0;
    let version;
    while (true) {
      signal.throwIfAborted();
      const result = record(await files.readBytes(sessionId, location, { range: { offset } }, signal));
      const page = record(result.value);
      const { data, bytes } = page;
      if (result.ok !== true) throw Error(String(record(result.error).code));
      if (page.offset !== offset || !(data instanceof Uint8Array) || typeof page.version !== "string" || version !== void 0 && version !== page.version || !data.length && !page.eof) throw Error("read");
      if (typeof bytes === "number" && bytes > VIDEO_MAX_BYTES || offset + data.byteLength > VIDEO_MAX_BYTES) throw Error("size");
      version = page.version;
      offset += data.byteLength;
      parts.push(data.slice());
      if (page.eof) break;
    }
    if (!offset) throw Error("empty");
    return new File(parts, name, { type });
  }
  function videoFile(file) {
    const type = videoType(file.name);
    return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
  }

  // src/client/video-attachments.ts
  function sizeOf(element) {
    const meta = element.children[1]?.lastElementChild?.textContent ?? "";
    const ext = element.getAttribute("title")?.split(".").at(-1)?.toUpperCase();
    return ext && meta.toUpperCase().startsWith(ext) ? meta.slice(ext.length).trimStart() : meta;
  }
  function same(a, b) {
    return a.length === b.length && a.every(({ host, source, size }, i) => b[i].host === host && b[i].source === source && b[i].size === size);
  }
  function registerVideoAttachments(ctx, React, portal, chinese, useEnabled) {
    const { slots } = ctx;
    if (typeof slots?.entriesOfSlot !== "function") return;
    const { createElement: h, useState, useEffect, useRef, useLayoutEffect } = React;
    const { Card, Player } = createVideoCard(React, chinese);
    registerVideoTimeline(ctx, React, chinese, portal, Player, useEnabled);
    const display = (cards) => cards.map(({ host, id, ...props }) => portal(h(Card, props), host, id));
    function Reference({ path, sessionId, add, disabled }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const active = useRef(null);
      useEffect(() => () => active.current?.abort(), []);
      const target = useRef({ add, disabled });
      target.current = { add, disabled };
      const zh = chinese();
      async function attach() {
        const controller = new AbortController();
        active.current = controller;
        setError("");
        setBusy(true);
        try {
          const file = await readVideoReference(ctx, sessionId, path, controller.signal);
          if (!controller.signal.aborted && !target.current.disabled) target.current.add([file]);
        } catch (error2) {
          if (!controller.signal.aborted) setError(error2 instanceof Error && error2.message === "size" ? zh ? "视频超过 512 MB" : "Video over 512 MB" : zh ? "无法读取视频" : "Cannot read video");
        } finally {
          if (!controller.signal.aborted) setBusy(false);
        }
      }
      return h(
        "button",
        { type: "button", className: "cw-ref", disabled: disabled || busy, onClick: attach, title: path },
        busy ? h("progress", { "aria-label": zh ? "正在读取视频" : "Reading video" }) : (error || (zh ? "作为视频分析" : "Analyze video")) + " · " + path.split(/[\\/]/).at(-1)
      );
    }
    function DraftRail({ original, ...props }) {
      const { attachments, uploads, canAcceptDrop, onAddFiles, sessionId } = props;
      const references = props.useInput((s) => s.occurrences) ?? [];
      const anchor = useRef(null);
      const [cards, setCards] = useState([]);
      const desktop = Reflect.has(globalThis, "__DSH_HOST_PATHS__");
      const intake = React.useCallback((files, directories) => {
        onAddFiles(desktop ? files.map((f) => directories?.has(f) ? f : videoFile(f)) : files, directories);
      }, [desktop, onAddFiles]);
      useLayoutEffect(() => {
        const card = anchor.current?.closest("[data-composer-card]");
        if (!desktop || !canAcceptDrop || !card) return;
        const pick = (event) => {
          const input = event.target;
          if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
          const files = Array.from(input.files ?? []);
          if (!files.some((file) => videoType(file.name))) return;
          event.stopPropagation();
          input.value = "";
          intake(files);
        };
        const paste = (event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.some((file) => videoType(file.name))) return;
          event.preventDefault();
          event.stopPropagation();
          intake(files);
        };
        card.addEventListener("change", pick, true);
        card.addEventListener("paste", paste, true);
        return () => {
          card.removeEventListener("change", pick, true);
          card.removeEventListener("paste", paste, true);
        };
      }, [desktop, canAcceptDrop, intake]);
      useLayoutEffect(() => {
        const next = [];
        const root = anchor.current?.closest("[data-composer-card]");
        if (root && attachments.some((a) => a.kind === "file" && videoType(a.file.name))) {
          const hosts = Array.from(root.querySelectorAll("div[title]:has(> button)")).filter((el) => videoType(el.title));
          for (const { file, id, kind } of attachments) {
            if (kind !== "file" || !videoType(file.name)) continue;
            const host = hosts.shift();
            if (!host || host.title !== file.name || uploads[id]?.status !== "ready") continue;
            next.push({ host, id, name: file.name, source: file, size: sizeOf(host) });
          }
        }
        setCards((prev) => same(prev, next) ? prev : next);
      }, [attachments, uploads]);
      const compact = attachments.every((a) => a.kind === "file") && attachments.some((a) => videoType(a.file.name));
      return h(
        React.Fragment,
        null,
        h("span", { hidden: true, ref: anchor, className: compact ? "cw-video-files" : void 0 }),
        h("style", null, videoStyles),
        h(original, { ...props, onAddFiles: intake }),
        display(cards),
        sessionId && videoPaths(references).map((path) => {
          if (attachments.some((a) => a.file.name === path.split(/[\\/]/).at(-1))) return null;
          return h(Reference, { key: sessionId + path, path, sessionId, add: intake, disabled: !canAcceptDrop });
        })
      );
    }
    function History({ sessionId, messageId }) {
      return useEnabled(sessionId) ? h(HistoryCards, { sessionId, messageId }) : null;
    }
    function HistoryCards({ sessionId, messageId }) {
      const anchor = useRef(null);
      const [cards, setCards] = useState([]);
      useLayoutEffect(() => {
        const row = anchor.current?.closest("[data-chat-node-key]");
        if (!row || !sessionId || !messageId) return;
        const files = Array.from(row.querySelectorAll("[data-message-attachments] > span[title]")).filter((el) => videoType(el.title));
        const next = files.map((host, index) => {
          const id = new URLSearchParams({ sessionId, message: messageId, index: String(index) }).toString();
          return { host, id, name: host.title, source: "codex-ws/video?" + id, size: sizeOf(host) };
        });
        setCards((prev) => same(prev, next) ? prev : next);
      }, [messageId, sessionId]);
      return h(React.Fragment, null, h("span", { hidden: true, ref: anchor }), display(cards));
    }
    const rail = "conversation.input.attachments";
    slots.inject(rail, () => {
      let dispose;
      const install = () => {
        const base = slots.entriesOfSlot(rail).find((entry) => entry.locale === "conversation" && (entry.options.priority ?? 0) === 0);
        if (!base || dispose) return;
        unsubscribe?.();
        dispose = slots.register(
          { name: rail, priority: -1, locale: base.locale, inject: base.inject },
          (props) => useEnabled(props.sessionId) ? h(DraftRail, { ...props, original: base.component }) : h(base.component, props)
        );
      };
      let unsubscribe;
      install();
      if (!dispose) unsubscribe = slots.subscribe(rail, install);
      return () => {
        unsubscribe?.();
        dispose?.();
      };
    });
    const before = "conversation.chat.user.before";
    slots.inject(before, () => slots.register({
      name: before,
      id: "codex-ws-video",
      priority: 1e3,
      select(owner) {
        const { rpcId } = record(record(owner).source);
        return typeof rpcId === "string" ? "request:" + rpcId : null;
      }
    }, (props) => h(History, { sessionId: props.sessionId, messageId: props.matched })));
    const name = "conversation.chat.node";
    const key = "steering";
    slots.inject(name, () => {
      let dispose;
      let unsubscribe;
      const mount = () => {
        const base = slots.entriesOfSlot(name).find((e) => e.options.key === key && e.locale === "chat" && !e.options.priority);
        if (!base || dispose) return;
        unsubscribe?.();
        dispose = slots.register({ name, key, priority: -1, locale: base.locale, inject: base.inject }, (props) => {
          const { messageId } = props.node.data;
          return h(
            React.Fragment,
            null,
            h(base.component, props),
            messageId && h(History, { sessionId: props.sessionId, messageId })
          );
        });
      };
      mount();
      if (!dispose) unsubscribe = slots.subscribe?.(name, mount);
      return () => {
        unsubscribe?.();
        dispose?.();
      };
    });
  }

  // src/client/index.ts
  var styles = `
.dsh-codex-ws {
  display:grid; grid-column:1 / -1; gap:12px; min-width:0;
  padding-top:12px; border-top:0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-interactive-bg-hover));
  font-size:13px; line-height:20px; color:var(--dsw-alias-label-primary); container-type:inline-size;
}
/* Stay in sync with an unsaved protocol change in the same editor. */
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-ws { display:none }
.dsh-codex-ws .bar { display:flex; align-items:center; gap:8px; min-height:28px }
.dsh-codex-ws .title { flex:1; min-width:0; font-size:13px; line-height:20px; font-weight:500; color:var(--dsw-alias-label-primary) }
.dsh-codex-ws .switch {
  box-sizing:border-box; position:relative; flex:0 0 auto; width:36px; height:20px; padding:2px;
  border:0; border-radius:999px; corner-shape:round;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); cursor:pointer;
}
.dsh-codex-ws .switch[aria-checked=true] {
  background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill));
}
.dsh-codex-ws .switch::before {
  content:""; display:block; width:16px; height:16px; border-radius:50%; corner-shape:round;
  background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground));
  transition:transform 120ms ease;
}
.dsh-codex-ws .switch[aria-checked=true]::before {
  background:var(--dsw-alias-label-primary-foreground); transform:translateX(16px);
}
.dsh-codex-ws .choices { display:grid; grid-template-columns:1fr 1fr; gap:12px 16px }
.dsh-codex-ws .choices > div { min-width:0 }
.dsh-codex-ws .label {
  display:block; font-size:12px; line-height:18px; font-weight:500;
  color:var(--dsw-alias-label-secondary); margin-bottom:6px;
}
.dsh-codex-ws .head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px }
.dsh-codex-ws .head .label { margin-bottom:0 }
.dsh-codex-ws .reset {
  box-sizing:border-box; display:inline-flex; align-items:center; flex:none; height:20px; padding:0 6px;
  border:0; border-radius:var(--dsw-radius-sm, 6px); background:transparent;
  color:var(--dsw-alias-label-tertiary); font:inherit; font-size:12px; line-height:18px; cursor:pointer;
}
.dsh-codex-ws .reset:disabled { opacity:.4; cursor:default }
.dsh-codex-ws .options {
  display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0, 1fr); gap:2px; padding:3px;
  border-radius:var(--dsw-radius-md, 10px);
  background:var(--dsw-alias-interactive-bg-hover);
}
.dsh-codex-ws .options button {
  box-sizing:border-box; min-height:28px; padding:0 8px; border:0;
  border-radius:var(--dsw-radius-sm, 7px); background:transparent;
  font:inherit; font-size:12px; line-height:18px; font-weight:500;
  color:var(--dsw-alias-label-secondary); cursor:pointer; white-space:nowrap;
  transition:color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}
@media (hover: hover) {
  .dsh-codex-ws .reset:hover:not(:disabled) {
    background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-secondary);
  }
  .dsh-codex-ws .options button:hover:not(:disabled) { color:var(--dsw-alias-label-primary) }
}
.dsh-codex-ws .options button[aria-pressed=true] {
  background:var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-layer-3, #fff));
  color:var(--dsw-alias-label-primary);
  box-shadow:var(--dsw-elevation-soft, 0 1px 2px rgba(0, 0, 0, .08));
}
.dsh-codex-ws button:disabled { cursor:default; opacity:.45 }
.dsh-codex-ws[aria-busy=true] button:disabled { cursor:wait }
.dsh-codex-ws button:focus-visible {
  outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset:1px;
}
.dsh-codex-ws .field { position:relative; display:flex; align-items:center }
.dsh-codex-ws .input {
  box-sizing:border-box; width:100%; height:34px; padding:0 28px 0 10px;
  border:0.5px solid var(--dsw-alias-border-l4, var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)));
  border-radius:var(--dsw-radius-md, 10px); font:inherit; font-size:13px; line-height:20px;
  background:var(--dsw-alias-bg-layer-1, transparent); color:var(--dsw-alias-label-primary);
}
.dsh-codex-ws .input:focus { outline:none; border-color:var(--dsw-alias-state-business-primary) }
.dsh-codex-ws .input[aria-invalid=true] { border-color:var(--dsw-alias-state-error-primary) }
.dsh-codex-ws .input::placeholder { color:var(--dsw-alias-label-tertiary) }
.dsh-codex-ws .input:disabled { opacity:.6; cursor:default }
.dsh-codex-ws .unit {
  position:absolute; inset-inline-end:10px; pointer-events:none;
  font-size:12px; color:var(--dsw-alias-label-tertiary);
}
.dsh-codex-ws [role=alert] { font-size:12px; line-height:18px; color:var(--dsw-alias-state-error-primary) }
.dsh-codex-ws .invalid { margin-top:4px }
@media (pointer: coarse) {
  .dsh-codex-ws .input { font-size:16px }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-codex-ws .switch::before, .dsh-codex-ws .options button { transition:none }
}
@container (max-width: 510px) {
  .dsh-codex-ws .choices { grid-template-columns:1fr; gap:10px }
  .dsh-codex-ws .options button { min-height:34px }
  .dsh-codex-ws .input { height:40px }
  .dsh-codex-ws .reset { min-height:28px; padding:0 8px }
}
@container (max-width: 255px) {
  .dsh-codex-ws .options button { white-space:normal; padding:3px; overflow-wrap:anywhere }
}`;
  window.__ModuleLoader__?.load({
    id: "dsh-codex-ws",
    factory(require2) {
      const React = require2("react");
      const { createElement: h, useEffect, useState, useSyncExternalStore } = React;
      const store = createProviderStore();
      const useProviders = () => useSyncExternalStore(store.subscribe, store.getSnapshot);
      const chinese = () => document.documentElement.lang.toLowerCase().startsWith("zh");
      const controls = createPersistentControls(React, chinese, (node, target) => require2("react-dom").createPortal(node, target));
      const ModelSettingsControl = createModelSettings(React);
      function AdvancedMount({ children, renderModel, onClose }) {
        const anchor = React.useRef(null);
        const closeRef = React.useRef(onClose);
        closeRef.current = onClose;
        const [target, setTarget] = useState(null);
        const [seats, setSeats] = useState([]);
        const enabled = !!renderModel;
        React.useLayoutEffect(() => {
          const row = anchor.current?.closest("li");
          if (!row) return;
          const hadTarget = { current: false };
          const locate = () => {
            const bodies = row.querySelectorAll("section[aria-label] > div[id], details > div");
            const body = Array.from(bodies).find((node) => node.querySelector(':scope > div > input[type="text"][aria-label]')) ?? null;
            if (hadTarget.current && !body) closeRef.current?.();
            hadTarget.current = !!body;
            setTarget(body);
            const next = enabled ? modelSeats(row) : [];
            setSeats((previous) => previous.length === next.length && previous.every((seat, i) => seat.target === next[i].target && seat.inputs === next[i].inputs && seat.key === next[i].key && seat.disabled === next[i].disabled) ? previous : next);
          };
          locate();
          const observer = new MutationObserver(locate);
          observer.observe(row, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-expanded", "value", "disabled"] });
          row.addEventListener("input", locate);
          return () => {
            observer.disconnect();
            row.removeEventListener("input", locate);
          };
        }, [enabled]);
        return h(
          React.Fragment,
          null,
          h("span", { ref: anchor, hidden: true }),
          target && require2("react-dom").createPortal(children, target),
          enabled && h("style", null, persistentStyles + modelSettingsStyles),
          renderModel && seats.map((seat) => require2("react-dom").createPortal(renderModel(seat), seat.target, seat.key))
        );
      }
      function ProviderCard({ provider, configured }) {
        const row = useProviders().find((item) => item.provider === provider.provider);
        const [pending, setPending] = useState(false);
        const [error, setError] = useState();
        const [postTurnDraft, setPostTurnDraft] = useState(null);
        const [postTurnError, setPostTurnError] = useState("");
        const [asyncDraft, setAsyncDraft] = useState(null);
        const [asyncError, setAsyncError] = useState("");
        if (!configured || !row) return null;
        const zh = chinese();
        const clearLocal = () => {
          setPostTurnDraft(null);
          setPostTurnError("");
          setAsyncDraft(null);
          setAsyncError("");
          setError(void 0);
        };
        const postTurnVisible = row.remoteCompact && !!row.postTurnCompactPercent;
        const asyncVisible = row.remoteCompact && !!row.asyncCompact;
        const hasDraft = postTurnVisible && postTurnDraft !== null || asyncVisible && asyncDraft !== null;
        const keepClick = (event) => {
          if (hasDraft) event.preventDefault();
        };
        const defaultPercent = 65;
        const parsePercent = (draft, report) => {
          const value = draft.trim() || String(defaultPercent);
          const number = Number(value);
          const valid = /^\d+$/.test(value) && number >= 1 && number <= 100;
          report(valid ? "" : zh ? "请输入 1–100 的整数。" : "Enter an integer from 1 to 100.");
          return valid ? number : void 0;
        };
        const save = async (patch) => {
          if (pending) return;
          const next = { ...patch };
          const hideFields = !("model" in next) && (next.enabled === false || next.remoteCompact === false);
          if (!("model" in next) && !hideFields && row.enabled) {
            if (postTurnVisible && postTurnDraft !== null && next.postTurnCompactPercent === void 0) {
              next.postTurnCompactPercent = parsePercent(postTurnDraft, setPostTurnError);
            }
            if (asyncVisible && asyncDraft !== null && next.asyncCompact !== false && next.asyncCompactPercent === void 0) {
              next.asyncCompactPercent = parsePercent(asyncDraft, setAsyncError);
            }
          }
          setPending(true);
          setError(void 0);
          try {
            await store.save(provider.provider, next);
            if ("model" in next) return;
            if (hideFields || next.postTurnCompactPercent !== void 0) {
              setPostTurnDraft(null);
              setPostTurnError("");
            }
            if (hideFields || next.asyncCompact === false || next.asyncCompactPercent !== void 0) {
              setAsyncDraft(null);
              setAsyncError("");
            }
          } catch (err) {
            const message = err instanceof Error && err.message === "Model unavailable" ? zh ? "请先保存模型并开启 Codex 模式。" : "Save the model and enable Codex mode first." : zh ? "保存失败，请重试。" : "Could not save. Please retry.";
            setError("model" in next ? { message, model: next.model, persistent: "allowPersistent" in next } : { message });
          } finally {
            setPending(false);
          }
        };
        const renderModel = ({ model, disabled, inputs }) => {
          const checked = allowsPersistent(row, model);
          const video = allowsVideo(row, model);
          const failure = error?.model === model ? error : void 0;
          return h(
            React.Fragment,
            null,
            inputs && require2("react-dom").createPortal(videoCheckbox(
              React,
              inputs,
              zh,
              video,
              pending || disabled,
              () => save({ model, allowVideo: !video })
            ), inputs),
            h(ModelSettingsControl, {
              zh,
              value: modelSettings(row, model),
              efforts: modelEfforts(row, model),
              changed: video || checked || Object.hasOwn(row.modelSettings ?? {}, model),
              disabled: pending || disabled,
              error: !failure?.persistent ? failure?.message : void 0,
              change: (settings) => save({ model, settings }),
              reset: () => save({ model, resetModel: true })
            }),
            h(controls.ModelSwitch, {
              checked,
              disabled: pending || disabled,
              change: () => save({ model, allowPersistent: !checked }),
              error: failure?.persistent ? failure.message : void 0
            })
          );
        };
        const group = (label, options, names, selected, change, disabled = false) => h(
          "div",
          { role: "group", "aria-label": label },
          h("span", { className: "label" }, label),
          h("div", { className: "options" }, options.map((value) => h("button", {
            key: value,
            type: "button",
            "aria-pressed": !disabled && selected === value,
            disabled: pending || disabled,
            onMouseDown: keepClick,
            onClick: () => {
              if (selected !== value) change(value);
            }
          }, names[value])))
        );
        const percentField = (label, saved, draft, setDraft, fieldError, setFieldError, commit) => {
          const effective = saved ?? defaultPercent;
          const value = draft ?? String(effective);
          const atDefault = effective === defaultPercent && (draft === null || draft.trim() === String(defaultPercent));
          const submit = (reset = false) => {
            if (pending || !reset && draft === null) return;
            const parsed = parsePercent(reset ? "" : draft ?? "", setFieldError);
            if (parsed === void 0) return;
            if (effective === parsed) setDraft(null);
            else commit(parsed);
          };
          return h(
            "div",
            { role: "group", "aria-label": label },
            h(
              "div",
              { className: "head" },
              h("span", { className: "label" }, label),
              h("button", {
                className: "reset",
                type: "button",
                disabled: pending || atDefault,
                "aria-label": zh ? `恢复默认${label}` : `Reset ${label}`,
                onMouseDown: (event) => event.preventDefault(),
                onClick: () => submit(true)
              }, zh ? "恢复默认" : "Reset")
            ),
            h(
              "div",
              { className: "field" },
              h("input", {
                className: "input",
                type: "text",
                inputMode: "numeric",
                "aria-label": label,
                ...fieldError ? { "aria-invalid": true } : {},
                placeholder: String(defaultPercent),
                value,
                disabled: pending,
                onChange: (event) => {
                  setFieldError("");
                  setDraft(event.target.value);
                },
                onBlur: () => {
                  void submit();
                },
                onKeyDown: (event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submit();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setDraft(null);
                    setFieldError("");
                  }
                }
              }),
              h("span", { className: "unit", "aria-hidden": true }, "%")
            ),
            ...fieldError ? [h("div", { role: "alert", className: "invalid" }, fieldError)] : []
          );
        };
        const name = zh ? "Codex 模式" : "Codex mode";
        const channelDefault = !hasDraft && row.transport === "sse" && !row.steering && !row.remoteCompact && (!row.cacheTtl || row.cacheTtl === "default") && !row.postTurnCompactPercent && !row.asyncCompact && (!row.asyncCompactPercent || row.asyncCompactPercent === defaultPercent);
        const resetChannel = () => save({
          transport: "sse",
          steering: false,
          remoteCompact: false,
          cacheTtl: "default",
          postTurnCompactPercent: 0,
          asyncCompact: false,
          asyncCompactPercent: defaultPercent
        });
        return h(AdvancedMount, { renderModel: row.enabled ? renderModel : void 0, onClose: clearLocal }, h(
          "div",
          { className: "dsh-codex-ws", "aria-busy": pending },
          h("style", null, styles),
          h(
            "div",
            { className: "bar" },
            h("span", { className: "title" }, name),
            row.enabled && h("button", {
              className: "reset",
              type: "button",
              disabled: pending || channelDefault,
              onMouseDown: (event) => event.preventDefault(),
              onClick: () => {
                void resetChannel();
              }
            }, zh ? "恢复渠道默认" : "Reset provider defaults"),
            h("button", {
              className: "switch",
              type: "button",
              role: "switch",
              "aria-label": name,
              "aria-checked": row.enabled,
              disabled: pending,
              onMouseDown: keepClick,
              onClick: () => save({ enabled: !row.enabled })
            })
          ),
          row.enabled && h(
            "div",
            { className: "choices" },
            group(zh ? "传输方式" : "Transport", TRANSPORTS, {
              auto: zh ? "WS 优先" : "WS first",
              websocket: "WebSocket",
              sse: "SSE"
            }, row.transport, (transport) => save({ transport })),
            row.transport !== "sse" && group(zh ? "实时追加指令" : "Mid-turn steering", ["off", "on"], {
              off: zh ? "禁用" : "Off",
              on: zh ? "启用" : "On"
            }, row.steering ? "on" : "off", (value) => save({ steering: value === "on" })),
            group(zh ? "远程压缩" : "Remote compaction", ["on", "off"], {
              on: zh ? "启用" : "On",
              off: zh ? "禁用" : "Off"
            }, row.remoteCompact ? "on" : "off", (value) => save({ remoteCompact: value === "on" })),
            group(zh ? "提示缓存时长" : "Prompt cache duration", CACHE_TTLS, {
              default: zh ? "默认" : "Default",
              "30m": zh ? "30 分钟" : "30 min",
              "12h": zh ? "12 小时" : "12 hr"
            }, row.cacheTtl ?? "default", (cacheTtl) => save({ cacheTtl }), row.cacheDisabled),
            row.remoteCompact && group(zh ? "轮末自动压缩" : "Post-turn compaction", ["off", "on"], {
              off: zh ? "禁用" : "Off",
              on: zh ? "启用" : "On"
            }, row.postTurnCompactPercent ? "on" : "off", (value) => save({ postTurnCompactPercent: value === "on" ? defaultPercent : 0 })),
            postTurnVisible && percentField(
              zh ? "轮末压缩阈值" : "Post-turn threshold",
              row.postTurnCompactPercent,
              postTurnDraft,
              setPostTurnDraft,
              postTurnError,
              setPostTurnError,
              (postTurnCompactPercent) => save({ postTurnCompactPercent })
            ),
            row.remoteCompact && group(zh ? "异步预压缩" : "Async compaction", ["off", "on"], {
              off: zh ? "禁用" : "Off",
              on: zh ? "启用" : "On"
            }, row.asyncCompact ? "on" : "off", (value) => save({ asyncCompact: value === "on" })),
            asyncVisible && percentField(
              zh ? "预压缩阈值" : "Async threshold",
              row.asyncCompactPercent,
              asyncDraft,
              setAsyncDraft,
              asyncError,
              setAsyncError,
              (asyncCompactPercent) => save({ asyncCompactPercent })
            )
          ),
          error && !error.model && h("div", { role: "alert" }, error.message)
        ));
      }
      function speedLabel(data) {
        const { firstMs, outputTokens, elapsedMs, generationMs } = record(data);
        const zh = chinese();
        const format = (ms) => (ms / 1e3).toFixed(2) + (zh ? " 秒" : " s");
        const parts = [];
        if (typeof firstMs === "number") parts.push((zh ? "首个输出 " : "First output ") + format(firstMs));
        if (typeof outputTokens === "number" && outputTokens > 0) {
          const rate = (ms) => (outputTokens * 1e3 / ms).toFixed(1) + " tok/s";
          if (typeof elapsedMs === "number" && elapsedMs > 0) parts.push((zh ? "全程平均 " : "End to end ") + rate(elapsedMs));
          if (typeof generationMs === "number" && generationMs > 0) parts.push((zh ? "引擎生成 " : "Engine ") + rate(generationMs));
        }
        return parts.join(" · ");
      }
      function LiveStatus({ query, fixed, modes, video }) {
        const [active, setActive] = useState(fixed ?? "websocket");
        const [read, setRead] = useState(null);
        const [notice, setNotice] = useState("");
        const [timing, setTiming] = useState("");
        const persistent = controls.useMode(query);
        useEffect(() => {
          const stream = new EventSource(STATE_ROUTE + "?" + query + "&recovery=1" + (modes ? "&persistent=1" : "") + (video ? "&video=1" : ""));
          setRead(null);
          setNotice("");
          setTiming("");
          stream.addEventListener("recovery", (event) => {
            try {
              const info = record(JSON.parse(event.data));
              const zh = chinese();
              if (info.kind === "buffering") setNotice(zh ? "服务端正在缓冲" : "Server buffering");
              else if (info.kind === "network") setNotice(zh ? "等待网络恢复" : "Waiting for network");
              else if (info.kind === "fallback") setNotice(zh ? "正在切换到 SSE" : "Switching to SSE");
              else if (info.kind === "retry" && Number.isInteger(info.attempt) && Number.isInteger(info.limit)) {
                setNotice((zh ? "正在重连 " : "Reconnecting ") + info.attempt + "/" + info.limit);
              } else setNotice("");
            } catch {
              setNotice("");
            }
          });
          stream.addEventListener("timing", (event) => {
            try {
              setTiming(speedLabel(JSON.parse(event.data)));
            } catch {
              setTiming("");
            }
          });
          stream.addEventListener("video", (event) => {
            try {
              const value = JSON.parse(event.data);
              setRead(isVideoRead(value) ? value : null);
            } catch {
              setRead(null);
            }
          });
          if (modes) stream.addEventListener("persistent", (event) => controls.update(query, event.data === "true"));
          stream.onmessage = ({ data }) => {
            if (data === "websocket" || data === "sse") setActive(data);
          };
          stream.onerror = () => {
            setRead(null);
            setNotice("");
            setTiming("");
            if (stream.readyState === EventSource.CLOSED) void store.refresh();
          };
          return () => {
            stream.close();
            controls.update(query);
          };
        }, [query, modes, video, fixed]);
        return h(
          React.Fragment,
          null,
          h(Badge, { active: fixed ?? active, auto: !fixed, persistent, timing }),
          notice && h("span", { role: "status", className: "cw-video-reads" }, notice),
          read && h(
            "span",
            { role: "status", className: "cw-video-reads", title: read.name },
            (chinese() ? "正在查看视频 " : "Reading video ") + timeLabel(read.start) + " – " + timeLabel(read.end)
          ),
          persistent && h("style", null, `
          [data-composer-card]:has(.cw-persistent-on) button[aria-haspopup="menu"] > span:has(> [data-model-id][data-provider-id]) + span:not(:has(*)) { display:none }
        `)
        );
      }
      function Badge({ active, auto, persistent, timing }) {
        const label = active === "sse" ? "SSE" : "WS";
        const title = (active === "sse" ? "SSE" : "WebSocket") + (auto ? chinese() ? " · WS 优先" : " · WS first" : "") + (timing ? "\n" + timing : "");
        return h("span", {
          className: "dsh-codex-ws-status",
          role: "status",
          title,
          style: {
            display: "inline-flex",
            alignItems: "center",
            flexShrink: 0,
            userSelect: "none",
            fontSize: 11,
            fontWeight: 600,
            lineHeight: "19px",
            letterSpacing: ".02em",
            padding: "0 6px",
            borderRadius: 6,
            background: "var(--dsw-alias-interactive-bg-hover)",
            color: "var(--dsw-alias-label-secondary)"
          }
        }, label, persistent && h(controls.Caption));
      }
      const empty = () => null;
      const noopSubscribe = () => () => {
      };
      function useSelected({ sessionId, directory }) {
        const providers = useSyncExternalStore(sessionId ? store.subscribe : noopSubscribe, store.getSnapshot);
        const snapshot = useSyncExternalStore(directory?.subscribe ?? noopSubscribe, directory?.getSnapshot ?? empty);
        const { provider, model } = record(record(snapshot).current);
        const choice = sessionId && validId(provider) && validId(model) ? { sessionId, provider, model } : void 0;
        const row = providers.find((item) => item.provider === provider && item.enabled);
        const allowPersistent = !!choice && allowsPersistent(row, choice.model);
        const effort = choice && row ? modelSettings(row, choice.model).effort : "default";
        return { row, choice, snapshot, allowPersistent, modelEffort: effort === "default" ? void 0 : effort };
      }
      function TransportStatus(props) {
        const { row, choice, snapshot, allowPersistent, modelEffort } = useSelected(props);
        if (!choice || !row) return null;
        const fixed = row.transport !== "auto" ? row.transport : void 0;
        const video = allowsVideo(row, choice.model);
        const query = modeKey(choice);
        return h(
          React.Fragment,
          null,
          h(LiveStatus, { key: query, query, modes: allowPersistent, video, fixed }),
          h("style", null, videoBadgeStyle([row])),
          h(controls.ThemeBridge, { key: "panel:" + query, choice, snapshot, allowPersistent, modelEffort, selectEffort: props.selectEffort, locked: false })
        );
      }
      function ModelOption(props) {
        const { locked, reportFailure, selectEffort } = props;
        const { row, choice, snapshot, allowPersistent, modelEffort } = useSelected(props);
        if (!choice || !row) return null;
        return h(controls.Option, { key: JSON.stringify(choice), choice, locked, reportFailure, snapshot, selectEffort, allowPersistent, modelEffort });
      }
      return {
        inject: ["slots", "remote", "remote.workspaceFiles", "modelDirectories", "conversation", "sessions", "typert"],
        apply(ctx) {
          registerVideoSubmit(ctx, chinese, store.getSnapshot);
          registerSteeringBridge(ctx);
          registerVideoAttachments(
            ctx,
            React,
            (node, target, key) => require2("react-dom").createPortal(node, target, key),
            chinese,
            (sessionId) => !!useSelected(sessionDirectory(ctx, sessionId)).row
          );
          registerViews(ctx, ProviderCard, TransportStatus, ModelOption, store.refresh);
          registerProgress(ctx.slots, React, chinese, function useRemoteEnabled(sessionId) {
            const { row } = useSelected(sessionDirectory(ctx, sessionId));
            return row?.remoteCompact ? row.provider : void 0;
          });
        }
      };
    }
  });
})();
