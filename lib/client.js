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
  function validId(value) {
    return typeof value === "string" && value.length > 0 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
  }
  function allowsPersistent(row, model) {
    return row?.enabled === true && row.persistentModels?.includes(model) === true;
  }
  function isProviderState(value) {
    return isRecord(value) && typeof value.provider === "string" && value.provider.trim() !== "" && typeof value.enabled === "boolean" && (value.persistentModels === void 0 || Array.isArray(value.persistentModels) && value.persistentModels.every(validId)) && isTransport(value.transport) && isFastMode(value.fast) && typeof value.remoteCompact === "boolean";
  }

  // src/client/adapter.ts
  function sessionDirectory(ctx, sessionId) {
    if (typeof sessionId !== "string" || !sessionId) return {};
    try {
      return { sessionId, directory: ctx.modelDirectories.directoryFor(sessionId).store };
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

  // src/client/persistent.ts
  function modelSeats(provider) {
    const seats = [];
    for (const row of provider.querySelectorAll('[data-row-key] > div[data-expanded="true"]')) {
      const id = row.querySelector(':scope > label > input[type="text"][aria-label]');
      const target = row.querySelector('input[inputmode="numeric"]')?.closest("label")?.parentElement;
      if (!id || !target || target.parentElement !== row) continue;
      const model = id.value;
      seats.push({
        target,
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
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-model { display:none }
.dsh-codex-model .heading { display:flex; align-items:center; gap:6px; min-height:28px }
.dsh-codex-model .help {
  color:inherit; background:none; border:1px solid var(--dsw-alias-label-tertiary); border-radius:50%;
  width:16px; height:16px; line-height:14px; font-size:11px; padding:0; cursor:help;
}
.dsh-codex-model .hint { display:none; overflow-wrap:anywhere }
.dsh-codex-model:has(.help:is(:hover,:focus)) .hint, .dsh-codex-model .hint.open { display:block }
.dsh-codex-model .toggle { margin-inline-start:auto; padding:3px 0 3px 12px; background:none; border:0; cursor:pointer }
.dsh-codex-model [role=alert] { color:var(--dsw-alias-state-error-primary) }
.dsh-codex-menu {
  display:flex; align-items:center; gap:8px; justify-content:space-between; padding:8px 12px;
  width:100%; min-height:36px; border:0; border-radius:8px; background:transparent; cursor:pointer;
  font:inherit; font-size:13px; color:var(--dsw-alias-label-primary); white-space:nowrap;
}
.dsh-codex-menu:hover, .dsh-codex-menu:focus-visible { background:var(--dsw-alias-interactive-bg-hover) }
.dsh-codex-model button:focus-visible, .dsh-codex-menu:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:-2px }
.dsh-codex-menu:disabled, .dsh-codex-model button:disabled { cursor:default; opacity:.5 }
.dsh-codex-toggle {
  display:flex; flex:none; align-items:center; width:36px; height:20px; padding:2px; box-sizing:border-box;
  background:var(--dsw-alias-border-l3, var(--dsw-alias-label-tertiary)); border-radius:99px; corner-shape:round;
}
.dsh-codex-toggle::before { content:""; background:var(--dsw-alias-label-primary-foreground); width:16px; height:16px; border-radius:50%; corner-shape:round }
[aria-checked=false] > .dsh-codex-toggle::before { background:var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground)) }
[aria-checked=true] > .dsh-codex-toggle { justify-content:flex-end; background:var(--dsw-alias-brand-primary, var(--dsw-alias-button-primary-fill)) }
.dsh-codex-effort-hidden { display:none !important }
`;
  function suspendEffort(control) {
    const menu = control.closest('[role="menu"]');
    const model = menu?.querySelector('button[role="menuitem"] [data-provider-id][data-model-id]');
    const effort = model?.closest("button")?.nextElementSibling;
    if (!(effort instanceof HTMLButtonElement) || effort.role !== "menuitem" || effort.disabled || !effort.matches(":has(> span + span + svg)")) return;
    effort.classList.add("dsh-codex-effort-hidden");
    effort.disabled = true;
    return () => {
      effort.classList.remove("dsh-codex-effort-hidden");
      effort.disabled = false;
    };
  }
  var modeQuery = (choice) => new URLSearchParams({ ...choice, persistent: "1" }).toString();
  function createPersistentControls(React, chinese) {
    const { createElement: h, useState, useLayoutEffect, useSyncExternalStore } = React;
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
      const zh = chinese();
      const [help, setHelp] = useState(false);
      const id = React.useId();
      const name = zh ? "Persistent 模式" : "Persistent mode";
      const hint = zh ? "允许在会话中选择 Persistent 持续推理模式，需要上游模型支持。" : "Allow Persistent reasoning in the conversation menu. Requires upstream model support.";
      return h(
        "div",
        { className: "dsh-codex-model" },
        h(
          "div",
          { className: "heading" },
          name,
          h("button", {
            type: "button",
            className: "help",
            "aria-label": zh ? "Persistent 模式说明" : "About Persistent mode",
            "aria-describedby": id,
            onClick: () => setHelp((value) => !value),
            onBlur: () => setHelp(false)
          }, "?"),
          h("button", {
            type: "button",
            role: "switch",
            className: "toggle",
            "aria-label": name,
            "aria-checked": checked,
            "aria-describedby": id,
            disabled,
            onClick: change
          }, h("span", { className: "dsh-codex-toggle", "aria-hidden": true }))
        ),
        h("div", { id, className: help ? "hint open" : "hint" }, hint),
        error && h("div", { role: "alert" }, error)
      );
    }
    function Option({ choice, locked, reportFailure }) {
      const query = modeQuery(choice);
      const active = useMode(query);
      const [pending, setPending] = useState(false);
      const button = React.useRef(null);
      useLayoutEffect(() => {
        if (active && button.current) return suspendEffort(button.current);
      }, [active, query]);
      const toggle = async () => {
        if (locked || pending || active === void 0) return;
        setPending(true);
        try {
          await selectPersistent(choice.sessionId, choice.provider, choice.model, !active);
        } catch {
          reportFailure(chinese() ? "切换 Persistent 失败，请检查模型设置。" : "Could not switch Persistent. Check model settings.");
        } finally {
          setPending(false);
        }
      };
      return h(
        React.Fragment,
        null,
        h("style", null, persistentStyles),
        h("button", {
          ref: button,
          type: "button",
          role: "switch",
          className: "dsh-codex-menu",
          "aria-label": "Persistent",
          "aria-checked": active === true,
          "aria-busy": pending || active === void 0,
          disabled: locked || pending || active === void 0,
          onClick: toggle,
          title: chinese() ? "仅对当前会话和模型生效" : "For this session and model only"
        }, "∞ Persistent", h("span", { className: "dsh-codex-toggle", "aria-hidden": true }))
      );
    }
    function Caption() {
      const ref = React.useRef(null);
      useLayoutEffect(() => {
        const card = ref.current?.closest("[data-composer-card]");
        const label = card?.querySelector('button[aria-haspopup="menu"] [data-provider-id][data-model-id]');
        const trigger = label?.closest("button");
        if (!trigger || !label) return;
        const next = label.parentElement?.nextElementSibling;
        const effort = next instanceof HTMLSpanElement && !next.childElementCount ? next : void 0;
        const previous = effort?.style.display;
        if (effort) effort.style.display = "none";
        const title = trigger.title, aria = trigger.getAttribute("aria-label");
        const caption = (label.textContent ?? "").trim() + " · Persistent";
        trigger.title = caption;
        trigger.setAttribute("aria-label", caption);
        return () => {
          if (effort) effort.style.display = previous ?? "";
          if (trigger.title === caption) trigger.title = title;
          if (trigger.getAttribute("aria-label") === caption) {
            if (aria === null) trigger.removeAttribute("aria-label");
            else trigger.setAttribute("aria-label", aria);
          }
        };
      });
      return h("span", { ref, title: "Persistent", "aria-label": "Persistent", style: { marginInlineStart: 4, fontSize: 15 } }, "∞");
    }
    return { ModelSwitch, Option, Caption, useMode, update };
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
            const enabled = useRemoteEnabled(running ? sessionId : void 0);
            const query = enabled && sessionId && id ? new URLSearchParams({ sessionId, compaction: id }).toString() : null;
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

  // src/client/index.ts
  var styles = `
.dsh-codex-ws {
  display:grid; grid-column:1 / -1; gap:12px; min-width:0; font-size:13px; line-height:20px;
  color:var(--dsw-alias-label-primary); container-type:inline-size;
}
/* Stay in sync with an unsaved protocol change in the same editor. */
li:has(option[value="openai-responses"]:not(:checked)) .dsh-codex-ws { display:none }
.dsh-codex-ws .mode {
  display:flex; align-items:center; justify-content:space-between; gap:12px; width:100%; padding:0;
  min-height:32px; border:0; border-radius:6px; background:transparent; color:inherit;
  font:inherit; font-weight:500; text-align:start; cursor:pointer;
}
.dsh-codex-ws .track {
  display:flex; align-items:center; flex:none; border-radius:99px; width:36px; height:22px;
  box-sizing:border-box; padding:3px; background:var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dsh-codex-ws .track::before {
  content:""; width:16px; height:16px; border-radius:50%; background:var(--dsw-alias-label-primary-foreground);
}
.dsh-codex-ws [aria-checked=true] .track { justify-content:flex-end; background:var(--dsw-alias-button-primary-fill) }
.dsh-codex-ws .choices { display:grid; grid-template-columns:1fr 1fr; gap:16px }
.dsh-codex-ws .choices > :last-child { grid-column:1 / -1 }
.dsh-codex-ws .label { display:block; font-weight:500; margin-bottom:6px }
.dsh-codex-ws .options {
  display:flex; gap:2px; padding:3px; border-radius:10px;
  background:var(--dsw-alias-interactive-bg-hover);
}
.dsh-codex-ws .options button {
  flex:1 0 auto; min-height:32px; padding:4px 7px; border:0; border-radius:7px; background:transparent;
  font:inherit; font-size:12px; color:var(--dsw-alias-label-secondary); cursor:pointer; white-space:nowrap;
}
.dsh-codex-ws .options button:hover { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-interactive-bg-hover) }
.dsh-codex-ws .options button[aria-pressed=true] {
  background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-foreground); font-weight:500;
}
.dsh-codex-ws button:disabled { cursor:wait }
.dsh-codex-ws button:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:1px }
.dsh-codex-ws [role=alert] { color:var(--dsw-alias-state-error-primary) }
@container (max-width: 510px) {
  .dsh-codex-ws .choices { grid-template-columns:1fr; gap:10px }
  .dsh-codex-ws .options button { min-height:36px }
}
@container (max-width: 255px) {
  .dsh-codex-ws .options button { flex:1 1 auto; white-space:normal; padding:3px; overflow-wrap:anywhere }
}`;
  window.__ModuleLoader__?.load({
    id: "dsh-codex-ws",
    factory(require2) {
      const React = require2("react");
      const { createElement: h, useEffect, useState, useSyncExternalStore } = React;
      const store = createProviderStore();
      const useProviders = () => useSyncExternalStore(store.subscribe, store.getSnapshot);
      const chinese = () => document.documentElement.lang.toLowerCase().startsWith("zh");
      const controls = createPersistentControls(React, chinese);
      function AdvancedMount({ children, renderModel }) {
        const anchor = React.useRef(null);
        const [target, setTarget] = useState(null);
        const [seats, setSeats] = useState([]);
        const enabled = !!renderModel;
        React.useLayoutEffect(() => {
          const row = anchor.current?.closest("li");
          if (!row) return;
          const locate = () => {
            const bodies = row.querySelectorAll("section[aria-label] > div[id], details > div");
            const body = Array.from(bodies).find((node) => node.querySelector(':scope > div > input[type="text"][aria-label]'));
            setTarget(body ?? null);
            const next = enabled ? modelSeats(row) : [];
            setSeats((previous) => previous.length === next.length && previous.every((seat, i) => seat.target === next[i].target && seat.key === next[i].key && seat.disabled === next[i].disabled) ? previous : next);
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
          enabled && h("style", null, persistentStyles),
          renderModel && seats.map((seat) => require2("react-dom").createPortal(renderModel(seat), seat.target, seat.key))
        );
      }
      function ProviderCard({ provider, configured }) {
        const row = useProviders().find((item) => item.provider === provider.provider);
        const [pending, setPending] = useState(false);
        const [error, setError] = useState("");
        const [errorModel, setErrorModel] = useState("");
        if (!configured || !row) return null;
        const zh = chinese();
        const save = async (patch) => {
          if (pending) return;
          setPending(true);
          setError("");
          setErrorModel("model" in patch ? patch.model : "");
          try {
            await store.save(provider.provider, patch);
          } catch (err) {
            setError(err instanceof Error && err.message === "Model unavailable" ? zh ? "请先保存模型，再开启 Persistent。" : "Save this model before enabling Persistent." : zh ? "保存失败，请重试。" : "Could not save. Please retry.");
          } finally {
            setPending(false);
          }
        };
        const renderModel = ({ model, disabled }) => {
          const checked = allowsPersistent(row, model);
          return h(controls.ModelSwitch, {
            checked,
            disabled: pending || disabled,
            change: () => save({ model, allowPersistent: !checked }),
            error: errorModel === model ? error : void 0
          });
        };
        const group = (label, options, names, selected, change) => h(
          "div",
          { role: "group", "aria-label": label },
          h("span", { className: "label" }, label),
          h("div", { className: "options" }, options.map((value) => h("button", {
            key: value,
            type: "button",
            "aria-pressed": selected === value,
            disabled: pending,
            onClick: () => {
              if (selected !== value) change(value);
            }
          }, names[value])))
        );
        const name = zh ? "Codex 模式" : "Codex mode";
        return h(AdvancedMount, { renderModel: row.enabled ? renderModel : void 0 }, h(
          "div",
          { className: "dsh-codex-ws", "aria-busy": pending },
          h("style", null, styles),
          h(
            "button",
            {
              className: "mode",
              type: "button",
              role: "switch",
              "aria-label": name,
              "aria-checked": row.enabled,
              disabled: pending,
              onClick: () => save({ enabled: !row.enabled })
            },
            name,
            h("span", { className: "track", "aria-hidden": true })
          ),
          row.enabled && h(
            "div",
            { className: "choices" },
            group(zh ? "传输方式" : "Transport", TRANSPORTS, {
              auto: zh ? "WS 优先" : "WS first",
              websocket: "WebSocket",
              sse: "SSE"
            }, row.transport, (transport) => save({ transport })),
            group(zh ? "加速模式" : "Speed", FAST_MODES, {
              disabled: zh ? "禁用" : "Off",
              fast: "Fast",
              ultrafast: "Ultrafast"
            }, row.fast, (fast) => save({ fast })),
            group(zh ? "远程压缩" : "Remote compaction", ["off", "on"], {
              off: zh ? "禁用" : "Off",
              on: zh ? "启用" : "On"
            }, row.remoteCompact ? "on" : "off", (value) => save({ remoteCompact: value === "on" }))
          ),
          error && !errorModel && h("div", { role: "alert" }, error)
        ));
      }
      function LiveStatus({ query, fixed, modes }) {
        const [active, setActive] = useState(fixed ?? "websocket");
        const persistent = controls.useMode(query);
        useEffect(() => {
          const stream = new EventSource(STATE_ROUTE + "?" + query);
          if (modes) stream.addEventListener("persistent", (event) => controls.update(query, event.data === "true"));
          stream.onmessage = ({ data }) => {
            if (data === "websocket" || data === "sse") setActive(data);
          };
          stream.onerror = () => {
            if (stream.readyState === EventSource.CLOSED) void store.refresh();
          };
          return () => {
            stream.close();
            controls.update(query);
          };
        }, [query, modes, fixed]);
        return h(Badge, { active: fixed ?? active, auto: !fixed, persistent });
      }
      function Badge({ active, auto, persistent }) {
        const label = active === "sse" ? "SSE" : "WS";
        const title = (active === "sse" ? "SSE" : "WebSocket") + (auto ? chinese() ? " · WS 优先" : " · WS first" : "");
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
        return { row: providers.find((item) => item.provider === provider && item.enabled), model };
      }
      function TransportStatus(props) {
        const { sessionId } = props;
        const { row, model } = useSelected(props);
        if (!row || !sessionId || typeof model !== "string") return null;
        const modes = allowsPersistent(row, model);
        const fixed = row.transport !== "auto" ? row.transport : void 0;
        if (fixed && !modes) return h(Badge, { active: fixed });
        const choice = { sessionId, provider: row.provider, model };
        const query = modes ? modeQuery(choice) : new URLSearchParams(choice).toString();
        return h(LiveStatus, { key: query, query, modes, fixed });
      }
      function PersistentOption(props) {
        const { sessionId, locked, reportFailure } = props;
        const { row, model } = useSelected(props);
        if (!sessionId || !row || typeof model !== "string" || !allowsPersistent(row, model)) return null;
        const choice = { sessionId, provider: row.provider, model };
        return h(controls.Option, { key: modeQuery(choice), choice, locked, reportFailure });
      }
      return {
        inject: ["slots", "remote", "modelDirectories"],
        apply(ctx) {
          registerViews(ctx, ProviderCard, TransportStatus, PersistentOption, store.refresh);
          registerProgress(ctx.slots, React, chinese, function useRemoteEnabled(sessionId) {
            return useSelected(sessionDirectory(ctx, sessionId)).row?.remoteCompact === true;
          });
        }
      };
    }
  });
})();
