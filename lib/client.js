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
  function isProviderState(value) {
    return isRecord(value) && typeof value.provider === "string" && value.provider.trim() !== "" && typeof value.enabled === "boolean" && isTransport(value.transport) && isFastMode(value.fast) && typeof value.remoteCompact === "boolean";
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
  function registerViews(ctx, Card, Status, refresh) {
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
  async function request(init) {
    const response = await fetch(STATE_ROUTE, init);
    if (!response.ok) throw Error("Provider settings unavailable");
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
      function AdvancedMount({ children }) {
        const anchor = React.useRef(null);
        const [target, setTarget] = useState(null);
        React.useLayoutEffect(() => {
          const row = anchor.current?.closest("li");
          if (!row) return;
          const locate = () => {
            const bodies = row.querySelectorAll("section[aria-label] > div[id], details > div");
            const body = Array.from(bodies).find((node) => node.querySelector(':scope > div > input[type="text"][aria-label]'));
            setTarget(body ?? null);
          };
          locate();
          const observer = new MutationObserver(locate);
          observer.observe(row, { childList: true, subtree: true });
          return () => observer.disconnect();
        }, []);
        return h(
          React.Fragment,
          null,
          h("span", { ref: anchor, hidden: true }),
          target && require2("react-dom").createPortal(children, target)
        );
      }
      function ProviderCard({ provider, configured }) {
        const row = useProviders().find((item) => item.provider === provider.provider);
        const [pending, setPending] = useState(false);
        const [error, setError] = useState("");
        if (!configured || !row) return null;
        const zh = chinese();
        const save = async (patch) => {
          if (pending) return;
          setPending(true);
          setError("");
          try {
            await store.save(provider.provider, patch);
          } catch {
            setError(zh ? "保存失败，请重试。" : "Could not save. Please retry.");
          } finally {
            setPending(false);
          }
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
        return h(AdvancedMount, null, h(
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
          error && h("div", { role: "alert" }, error)
        ));
      }
      function AutoStatus({ query }) {
        const [active, setActive] = useState("websocket");
        useEffect(() => {
          const stream = new EventSource(STATE_ROUTE + "?" + query);
          stream.onmessage = ({ data }) => {
            if (data === "websocket" || data === "sse") setActive(data);
          };
          return () => stream.close();
        }, [query]);
        return h(Badge, { active, auto: true });
      }
      function Badge({ active, auto }) {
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
        }, label);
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
        if (row.transport !== "auto") return h(Badge, { active: row.transport });
        const query = new URLSearchParams({ sessionId, provider: row.provider, model }).toString();
        return h(AutoStatus, { key: query, query });
      }
      return {
        inject: ["slots", "remote", "modelDirectories"],
        apply(ctx) {
          registerViews(ctx, ProviderCard, TransportStatus, store.refresh);
          registerProgress(ctx.slots, React, chinese, function useRemoteEnabled(sessionId) {
            return useSelected(sessionDirectory(ctx, sessionId)).row?.remoteCompact === true;
          });
        }
      };
    }
  });
})();
