# Codex WS 开发

## 插件接入

- [宿主](../src/index.ts)保留 Cordis 的 `codex-ws` 标识、`/codex-ws/state` 路由和 `$DSH_HOME/codex-ws/state.json`。包名和 Web 模块名都是 `dsh-codex-ws`。
- [渠道选择](../src/host/providers.ts)从 `llm/listConfigurableProviders` 和脱敏设置确定路由，仅接管明确配置 `openai-responses` 的 API Key 渠道。[配置](../src/host/config.ts)按请求读取，覆盖地址和密钥必须成对。密钥仅供宿主使用。Codex 模式默认关闭，直接透传原适配器与原生压缩服务；开启后接管该渠道的请求，初始协议为 SSE。
- [压缩接入](../src/host/compaction.ts)通过 `agentPresets.serviceFor()` 获取 Web 预设隔离组中的服务，同一实例只接管一次，最后一个 Agent 离开或卸载时复原。宿主直接提供服务时仍用 `ctx.inject()`。开关独立于会话保存。[远程请求](../src/features/compact.ts)优先 Codex V2，仅明确拒绝触发项时使用独立压缩接口。[检查点](../src/features/checkpoint.ts)随 DSH 摘要块保存，按来源匹配后重放。
- [请求](../src/features/responses.ts)处理文件、图片、工具与推理档位。[事件映射](../src/features/mapper.ts)输出 DSH 的内容块、用量和唯一终态。[回放](../src/features/replay.ts)只从匹配的来源恢复推理密文与消息阶段。图片依赖宿主附件服务。模型仅支持文本时使用占位内容。
- [传输](../src/features/transport.ts)在 WS 优先模式使用会话级恢复，显式 WebSocket 和 SSE 固定协议。连接按渠道、端点、凭据、会话、用途及实际握手身份隔离。完成后到达的连接级限额通知可以忽略，其他意外帧淘汰连接。
- [Web 适配](../src/client/adapter.ts)在 `settings.models.provider-card` 插槽内取得当前行。两个版本没有独立的高级设置插槽，[界面](../src/client/index.ts)用宿主 React Portal 挂载到该行的原生折叠区（新版 FoldSection，旧版 details），跟随编辑器挂载、折叠和草稿协议；卸载断开行内观察器。
- [状态路由](../src/host/state.ts)按渠道保存模式、传输、实时追加、提示缓存时长与压缩策略。`modelSettings` 按实际模型 ID 只保存非默认选项。`settings` 逐项写入，`resetModel` 只重置当前模型的选项、视频和 Persistent 许可。渠道重置不触碰模型或总开关。
- [模型控件](../src/client/model-settings.ts)只在 Responses Lite 旁提供型号说明。禁止按模型 ID 推断配置；[模型声明](../src/features/model-info.ts)读取宿主显式声明的推理档位与协议限制。默认关闭 Lite 和加速，推理摘要自动，不指定推理强度和输出详略。会话显式档位优先于模型默认值。[运行时](../src/host/runtime.ts)统一为正文、启动预热和压缩解析选项。
- [推理面板](../src/client/power.ts)通过 `conversation.input.model.options` 仅为已开启 Codex 模式的当前提供商展示。普通档位使用会话模型目录的 `select`。[滑块](../src/client/slider.ts)连续更新位置，跨档时更新预览，松手或滚轮停下后提交一次。[主题适配](../src/client/theme-bridge.ts)遵循同一条件，不修改主题文件。
- Persistent 仅按渠道与实际模型 ID 手动声明，`persistentModels` 缺省为空；`allowPersistent` 修改许可，`persistent` 仅切换指定会话。[模型开关](../src/client/persistent.ts)决定面板是否显示 ∞。状态键只含会话、渠道和模型，视频和持续推理标志只用于订阅。点按 ∞ 或越过最高档按住启用，不覆盖普通档位；从 ∞ 拖回时先选档，再退出持续推理。
- 持续推理优先使用公开 Responses 协议 `reasoning.experimental.persistent.deadline: "24h"` 和 `clock`，不发 `effort`。仅对正文与对应远程压缩生效。时序项附在相邻回放块上，不作为本地工具执行。
- [时钟兼容](../src/features/persistent.ts)：仅明确拒绝托管时钟、无输出与计量时，按 [Codex 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/time_reminder.rs) 的 `disabled` 档和时间提示重建一次请求。只复用投影，不重新上传附件。运行时按来源、端点、凭据、提供商和模型记忆，独立压缩接口的拒绝不改变正文。`codexWsClock` 记录毫秒值和轮次，重放时重建固定文本，轮内压缩携带截止时间。
- 会话在 `conversation.input.right` 读取 `modelDirectories` 的当前选择。只在该提供商开启 Codex 模式时显示标记，远程压缩进度订阅还要求启用远程压缩。WS 优先模式通过[状态流](../src/host/status.ts)显示实际传输方式，忽略标题等辅助请求。

## 视频输入

- 模型的 `videoModels` 选择只写插件状态，不把 `video` 写入 DSH 的文本、图片枚举。视频默认关闭，仅按渠道与模型的手动选择启用。会话 `sendSession` 在提交前检查视频，返回原生失败结果，不消费草稿。桌面端将选中的视频转为浏览器 File，避免走通用文件的路径引用分支。
- [视频类型](../src/shared/contracts.ts)按 Codex CLI `codex-rs/tui/src/sidebar_file.rs` 的视频扩展名识别文件。该表供侧栏打开文件使用；CLI 的 `InputModality` 只列文本、图片与音频。视频分析沿用 Responses 的托管读取协议。
- [视频上传](../src/features/video.ts)读取宿主验证过的 `readFileStream`，只向与 `/responses` 同级的 `/files` 发送一次请求，保留渠道路径前缀。上游文件 ID 与到期时间按渠道、凭据、会话和内容隔离。辅助请求、工具结果、普通路径引用不触发视频上传。
- [视频回放](../src/host/video-playback.ts)只接受已提交的会话消息与视频序号，使用原生附件服务的路径，在认证路由上提供 Range。客户端复用输入栏与消息来源插槽，片段列表从会话回放状态读取，不持久化帧或音频。
- [工作区视频](../src/client/video-reference.ts)按 Typert 注册的 `workspaceFiles/readBytes` 描述符选择参数格式：旧版传路径字符串，`0.4.0-alpha.2` 传会话执行目录下的绝对路径及已选择的执行主机。单次读取的全部页固定使用同一坐标，不因读取失败而切换主机。

## WS 优先状态机

基线：[Codex 0.180.0 ModelClient](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/client.rs)、[重试决策](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/responses_retry.rs)、[WS 端点](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/endpoint/responses_websocket.rs)。只使用宿主 Node 内置 WebSocket、fetch 和诊断通道，不依赖 Codex 安装或用户登录。

- [握手](../src/features/handshake.ts)按同步构造的 Undici 请求对象关联状态、服务端等待时间、请求 ID 和连接错误码；成功握手兼容两种协商上限事件。所有监听器在建连完成、失败或取消时释放。
- [轮次路由](../src/features/routing.ts)按 `agents.turnBoundaryOf(session).openTurnStartSeq` 区分用户和后台触发的真实轮次，缺失宿主投影时使用最后一条直接用户消息的 ID，分离可变元数据和可续接的规范输入。同一轮自动压缩和轮末自动压缩（`post_turn`）只推进 `window_number` 与 UUID 格式的 `context_window_id`，复用 `turn_id` 和首次有效的 `x-codex-turn-state`，实际换轮才切换路由。手动压缩单独路由。窗口号随检查点持久化，冷恢复、回滚和重复密文均以会话中的窗口为准。请求头附带 `x-codex-exclude` 和 `x-codex-exclude-stream-fields`；只在提示值可安全写入请求头时发送 `x-codex-routing-hint`，正文保留原模型 ID。
- [Responses Lite](../src/features/lite.ts) 按渠道和模型手动启用，支持 `additional_tools`、增量 `tool-addition`、稳定内容哈希 `id`、`reasoning.context: "all_turns"` 和 `function_call.namespace`。只有在没有输出或用量且上游明确拒绝 Lite 时才重建为标准请求，包括仅携带 Lite 请求头或 WS 元数据的情况。标准格式不发送普通历史或检查点中的 `namespace`。按来源、端点、凭据、提供商和模型记忆结果；切换 Lite 只清除该渠道下当前模型的记录。
- [启动预热](../src/host/prewarm.ts)按 [Codex 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/startup_prewarm.rs) 的前台抢占时序执行。仅新建或清空后空闲的 Agent（含首轮前切模重热）、WS 优先、具有提示缓存标识的普通模式会话参与；`prewarm: false` 关闭。就绪请求不串行补发预热。工具与 `projectOptions` 一致地移除 `deferLoading`，由宿主的作用域组装，不提交会话事件；预热只发送开发者前缀和工具声明。握手受 `connectTimeoutMs` 限制，空闲预热允许完成大前缀预填充，前台抢占时等待上限仍按起算时刻受 `connectTimeoutMs` 约束；发送前有输入则交出连接，发送后等候完成，仅在同连接、配置及前缀均匹配时复用响应 ID。热重载、历史恢复、辅助任务和重连不补预热。
- [重试](../src/features/recovery.ts)以一次流为单位：`streamMaxRetries` 默认 5，连接超时 15 秒，流空闲超时 300 秒；优先取 Retry-After，否则从 200 毫秒开始指数退避并加 ±10% 抖动。WS 优先在 HTTP 426、超出协商帧长、首帧前以 1009 关闭或重试耗尽时切换到 SSE。握手 426 禁用当前客户端的 WS；其他回退在 max(5 分钟, Retry-After) 后由新前台请求重探，旧一代连接不能回池。HTTP 接手后使用新的流重试预算。最终预算耗尽使用 `CODEX_RETRY_EXHAUSTED`，避免叠加 DSH 默认重试。
- [运行实例](../src/host/lifecycle.ts)按 Agent 归属连接和降级状态。`agent/disposed` 中止请求并清理本实例，原会话重新加载时保留缓存身份、重新允许 WS。热重载按 Agent 对象验证，避免旧实例释放误伤新客户端。
- SSE 内层对发起请求时的传输失败和 5xx 独立使用 `requestMaxRetries`（默认 4）。主对话及活跃轮次内 V2 的 HTTP 建连失败进入 `unboundedConnectionRetries`（默认开启），等待 5、10、20、40、60 秒，封顶后持续等待，不消耗普通流预算。流开始后断线、辅助用途、轮外压缩不进入无限等待。
- 显式 SSE 使用相同的 HTTP 恢复策略。显式 WebSocket 使用同一套 WS 重连策略，不切换到 SSE。`recovery` 状态流仅传阶段和次数，切换请求、终止或取消时清除。
- WS 在终态前关闭、报错或空闲超时时，尚未向 DSH 发出内容块的请求会清除暂存的用量、输出项和视频读取状态，V2 清除未完成的检查点，使用新连接全量重试。已经发出内容块或提交了插话时，返回 `TRANSPORT`，由宿主按渠道策略开新请求，避免拼接两次生成或执行残缺工具。已收到插话前段终态、正等待后继响应时不重放该终态。

## 实时追加指令

[宿主接入](../src/host/steer.ts)只在启用 `steering` 的会话正文 WS 上读取原生下一步队列的纯文本用户消息。按 [Responses 官方时序](https://developers.openai.com/api/docs/guides/steering)，[传输层](../src/features/steer.ts)在 `response.created` 后向同一连接发 `response.steer`。`accepted` 只表示排队，待自动续答真正建立再将原消息写入会话、移出待发送队列。多段输出保持一个终态，计费求和，压缩压力只取最后窗口。

若出现客户端工具调用，原生队列正常消费，只有原连接、原响应、消息 ID 和文本摘要均匹配时才去掉增量帧里的重复指令。断线或换连接的完整请求仍包含该输入。失败或未确认时不主动移除排队消息。

交接断线或宿主在交接前撤回、编辑指令时，关闭旧连接；仅在前一响应终态有效且没有未确认客户端工具调用时，以原生 `stop` 结束该步，由宿主消费仍在队列中的输入。遭撤回或修改的后继帧不写入会话、不执行工具。回放诊断字段 `codexWsSteerFallback` 区分有效完成与被插话打断，不建立旧连接的续接基线。

[宿主状态流](../src/host/steering-status.ts)和 [Web 状态桥](../src/client/steering.ts)按会话与提交 ID 提供追加状态，不改写原生发送模式和队列，不传输输入内容。

## 远程压缩与缓存

[异步预压缩](../src/host/async-compact.ts)参照 [Codex 后台候选](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/async_compaction.rs)。`asyncCompact` 和 `steering` 按提供商保存，默认均关闭；`asyncCompactPercent` 可配置 `1`–`100` 整数百分比（缺省 `65`，对齐 Codex `model_async_compact_threshold_percent`）。已启用远程压缩且占用达到阈值时，正文流开始后并发发起 V2 请求（WS 优先和 SSE 渠道走独立 HTTP/SSE，显式仅 WS 渠道走独立 WS 池），沿用正文实际的连接池键、`turn_id`、`x-codex-turn-state`、`window_number` 和 `context_window_id`，禁用缓存时也保持一致。每会话保留一个候选，最长 10 分钟，失败不探测独立压缩接口。仅 DSH 的压缩事务可采纳，检查渠道、模型、凭据、工具、历史前缀与选区。自动压力可只替换匹配的前缀，轮末压缩在候选之后仅追加纯工具/助手步骤时也可拼接后缀采纳，手动选区保持原样。后缀保留同模型的推理密文并计入检查点大小；换模回放时不发送旧模型的推理、时钟事件、消息阶段或工具命名空间。复用的检查点标记 `codexWs.prepared`，新窗口在收到自身首个样本前不会按旧计量再次预压缩。

[轮末自动压缩](../src/host/post-turn.ts)对应 [Codex post_turn](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/turn.rs)，`postTurnCompactPercent` 按提供商保存（`0` 表示关闭，启用时默认 `65`，可设为 `1`–`100` 的整数，对齐 Codex `model_post_turn_compact_threshold_percent`）。仅新完成的正文轮次、最近回答归属及当前渠道/模型均匹配、队列为空且达到阈值时调用 `compactNow`，并保留刚完成轮次的 `turnKey`、`turn_id` 与 `x-codex-turn-state`（仍使用有界重试）。该宿主接口负责空闲锁、选区与落盘，上游元数据仍用 `auto/post_turn`。新输入、换模、设置变更与卸载取消等待和在途压缩。前台压缩、裁剪和进度订阅均须匹配当前渠道。

`session-id`、`thread-id`、`x-client-request-id` 按版本命名空间、渠道、会话和用途生成稳定的 `cws_` 身份，隔离原生 DSH 的原始会话键，不依赖是否发送 `prompt_cache_key`。`cacheRetention: none` 或模型优先的 `compat.promptCacheKeyMode: disabled` 禁用提示缓存时省略缓存键和选项；启用且指定 `cacheTtl` 时主请求与 V2 传入 `prompt_cache_options.ttl`（`30m` 或 `12h`）。不向标题和单独的 `/compact` 传时长。默认不覆盖上游计费选择。

1. 启用提示缓存且有会话标识时，V2 和 `/responses/compact` 与对话使用同一 `prompt_cache_key`、`session-id`、`thread-id`、工具和开发者前缀。DSH 原生文本摘要与标题仍按用途隔离。独立接口只发送支持的字段，返回窗口按序保留；原样回显的受保护系统头由 DSH 重放一次。
2. V2 沿用请求头的推理档、温度和输出上限。[增量续接](../src/features/continuation.ts)要求同一连接上次请求的配置、输入和完整输出逐项匹配。手动和轮末压缩都遵循宿主选区。若宿主将末条回答留在选区外，须核对回答来源、响应 ID 和内容后才能补入请求，不扩大替换区间。
   - [压力判断](../src/host/pressure.ts)按宿主计量加待提交用户文本计算 90% 触发线。换小窗口按目标容量判断，旧模型生成 V2，目标模型回放。未配对工具不压缩。自动压缩覆盖到最近闭合的回答或工具组，未消费的尾部留在检查点外。
   - [内容保留](../src/features/retention.ts)按每 4 个 UTF-8 字节一个 token、图片 1,844 token，从新到旧分配 64,000 token。图片只保存附件引用。密文每 12 字节估一 token，计入缩减和下一次实际用量锚定之前的压力。超过 95% 可用窗口时只替换压缩副本的连续工具结果后缀。
   - 显式选区保持不变。手动压缩经核验包含末条回答时，重放只略过紧邻且摘要指纹相同的回答，编辑后照常发出。计量服务或容量不可用时仍由宿主选区。
3. 响应 ID 明确失效且无输出、无计量时，用原逻辑输入新建连接并全量重试，计入 WS 重试预算。仅有响应头的 `codex.response.metadata` 或 `response.metadata` 不算输出。只有触发项明确被拒且未产生输出或计量时才改走独立接口。压缩结果不建立对话基线；检查点后首轮发送新窗口，后续才能基于新回答续接。
4. [插件重装](../src/index.ts)时，同一 Cordis 根下的新版可在 15 秒内接手仍在线的空闲会话连接。只移交有缓存身份的对话连接，按凭据、端点、配置来源、渠道、会话和用途匹配。卸载即中止在途请求，未接管连接超时关闭。健康的会话连接不设本地空闲和年龄上限；辅助连接保留 3 分钟上限。
5. [完成响应](../src/features/stream.ts)在 DSH 回放元数据中附加 `codexWsBinding`，绑定请求配置、历史、回答、来源与当前凭据。重启、断线或改用 SSE 后，若手动选区恰好只留末条回答，且校验通过，V2 会把该回答还原到触发项前；不向新连接发送旧响应 ID，不增加预热请求。旧版本没有该标记、内容被编辑或配置改变时只发送 DSH 选区。该标记不进入上游请求。
6. 查看 `compaction/summary`：`summary[0].codexWs.requestPath` 区分 `ws-delta`、`ws-reused`（同连接全量）、`ws-new`、`ws-restored`（新连接恢复已校验的末条回答）、`ws-retry`、`sse` 和 `compact`。它只记录传输路径，不写密钥或响应 ID，也不进入模型输入。实际缓存读取看 `usage.cacheReadTokens`，显式 `0` 表示未命中，缺字段表示未知。读缓存占比的分母为 DSH 的 `inputTokens + cacheReadTokens + cacheWriteTokens`，不含输出。
7. DSH 把指令、技能目录、时间和运行环境也标作 `user` 角色。[构造请求](../src/features/responses.ts)时原样发送整个选区，仅将来源是 `user` 或没有来源的直接输入列为 V2 明文保留候选。新窗口标记 `userPrefixOnly`，再次压缩时可继续保留这些用户原话。旧版及独立接口的检查点仍原样回放，但不会把来源不明的提示再次当作用户输入抄进新检查点。宿主在窗口尾部按需追加的最新上下文保持原样。
8. 普通会话与工具调用记录实际传输路径 `message.source.replayState.response.codexWsPath`。成功完成且没有正文或工具调用时返回 `stop`，保留用量和已有的推理回放信息。若已有输出或用量后收到明确的模型错误，原本可自动重试的错误保留原状态码和信息，返回 `CODEX_REPLAY_BLOCKED`。显式配置的 `always` 策略由宿主控制。前导累计用量仅用于同一次请求的终态未提供计量的情况，不与终态重复相加。

## 验证

用 Node.js 24+ 执行 `npm ci && npm run check`。提交 [构建脚本](../scripts/build.ts)生成的两个入口及锁文件。新增安装资源时同步更新 `package.json` 和四个工作流的 `runtime`。

- `npm test` 只跑离线测试，包括路由、提供商配置、状态显示、消息投影、续接和打包入口。
- [协议差分](../tests/codex.compat.mjs)：`npm exec --yes --ignore-scripts --package=@openai/codex@0.180.0 -- dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/codex.compat.mjs --reference`。CLI 使用临时目录和回环上游。按 [Codex 启动预热](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/session/startup_prewarm.rs) 的两种时序，分别断言就绪首帧及预热首帧的固定预期，再与 CLI 实际轨迹逐帧比较。`compact` 场景检查压缩元数据、同轮路由、检查点全量和随后续接。去掉 `--reference` 后只验证固定预期，无需安装 CLI。
- [压缩联调](../tests/compaction.compat.mjs)使用真实预设注册表、隔离组、压缩服务及本机 WebSocket，模拟会话和远端响应，覆盖已完成工具步骤的压力压缩、短选区保护、重新导入插件后立即压缩与断线重放：`dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/compaction.compat.mjs`。
- 轮末压缩与时钟兼容：`dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/composer.browser.mjs --post-turn`。在隔离的 Web 会话中重现 `Unsupported tool type: clock`，检查最终回答、轮末压缩和下一轮检查点。最低版本换成 `0.2.2-rc.5`。
- [Provider 联调](../tests/provider.compat.mjs)从目标运行时载入 Cordis 和 DSH LLM，在本机 WebSocket 服务上验证打包后的插件。
- 实时追加专项对两个端点运行 `dsh-plugin-tools compat exec --version <版本> --offline -- node tests/composer.browser.mjs --live --busy-steering`；追加 `--mobile` 在 iPhone 13 模拟视口验证点击发送，默认桌面验证 Enter。场景覆盖原生忙时发送、追加状态桥、同连接续答及下一轮单次回放。
- 断线恢复：`dsh-plugin-tools compat exec --version 0.4.0-alpha.2 --offline -- node tests/composer.browser.mjs --recovery`。在独立 Web 会话中发送部分正文和未完成的函数参数后断开 WS，检查宿主重新请求，后续历史不包含中断内容。
- 运行 `dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/composer.browser.mjs --live`，以及 `0.2.2-rc.5` 对应命令。用独立的 Web 会话和本机 WS 对照并发预压缩、轮末采纳、插话发送、自动续答及下一轮单次回放。
- [浏览器回归](../tests/composer.browser.mjs)使用临时 Web 配置和本机 WebSocket 与 SSE 服务。先安装 Playwright WebKit，再对两个版本分别运行以下命令。可在脚本名后传入已存在的截图目录。
- 模型设置专项：`dsh-plugin-tools compat exec --version 0.4.0-alpha.2 --offline -- node tests/composer.browser.mjs --model-settings`。覆盖桌面和手机视口、五项独立选择、唯一的 Lite 说明、跨模型保存、渠道与模型重置以及实际 SSE 请求。
- 视频专项：`dsh-plugin-tools compat exec --version 0.4.0-alpha.2 --offline -- node tests/composer.browser.mjs --video`，换成 `0.2.2-rc.5` 复测旧版。需要 WebKit 和本机 FFmpeg（仅生成测试视频）。使用独立工作目录、两种视口与本机模拟 Files、SSE 和 WS，并通过真实的 Workspace Files RPC 读取工作区视频，不访问付费模型。
- 只验证推理面板：`dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/composer.browser.mjs 输出目录 --power`。最后可再传本机 `dsh-claude-style` 的包目录，在临时配置中逐帧检查独立弹窗和模型菜单选档时的按钮位置与焦点。在主题包目录后加 `--mobile` 可单独检查手机视口。
- 视频与推理联动：在 `--power` 的主题包目录后加 `--video`，检查视频和 Persistent 同时打开时的桌面、手机选档和附件间距。模拟网关在 `/v1/responses` 接受对话、在 `/v1/files` 接受上传。
- 只复现 Claude 模型主菜单的跳动：在上述主题包目录后加 `--menu`（手机用 `--menu --mobile`）。使用本机回环目录展示 DeepSeek 的倍率徽标和多行说明，直接操作模型列表底部的滑块。主题在选档时会拆装底部行，并在倍率提示挂载前测量菜单。除逐帧检查外，测试在列表重建和徽标挂载时也比对模型行、菜单和滑轨的位置。
- `tests/probe.mjs` 和[续接实测](../tests/continuation-live.mjs)会发送真实请求并可能计费，默认测试不执行。仅在配置专用 `CODEX_WS_TEST_BASE_URL`、`CODEX_WS_TEST_API_KEY` 后运行 `node tests/continuation-live.mjs gpt-6.3-astra --compact`。正常 V2 路径发 5 次合成请求：首次、预热后对话、手动压缩、新窗口首轮、再次续接。打印每段路径和计数，首次以外读数为零或缺失均报错。
- 将 `--compact` 换成 `--reinstall`（同宿主交接）或 `--reconnect`（先断开连接）单独验证，正常情况下压缩阶段应分别是 `ws-delta` 和 `ws-restored`。探针只操作测试进程的连接，不重装用户实际插件。

```sh
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.4.0-alpha.2 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/composer.browser.mjs
dsh-plugin-tools compat exec --version 0.4.0-alpha.2 -- node tests/composer.browser.mjs
```
