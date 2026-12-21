# DSH Responses WebSocket provider 验证报告

2026 年 12 月 21 日 · 插件 0.0.1 · macOS arm64 · Node.js 25.2.1

## 结论

DSH 的两个目标版本均通过本地 WebSocket 联调。打包后的插件能够接收 DSH 交给 provider 的请求，返回文本、推理摘要、函数调用、用量和终态。实测中，首轮返回工具调用，下一轮只上传工具结果。服务端明确拒绝旧响应 ID 后，插件用完整请求恢复了一次。

验证使用了本机 WebSocket 服务和合成数据。没有使用真实账号或调用计费模型。以下结果只覆盖列出的版本、协议行为和测试条件，不能证明所有第三方渠道都兼容或系统不存在缺陷。

## Provider 负责的范围

插件沿用 [`llm/stream` 接入点](../src/index.ts)，读取 `GenerateOptions`，向 DSH 交付 `StreamChunk`。DSH 继续管理会话、历史、压缩、工具执行和请求级重试。插件使用传入的 `sessionId` 和 `purpose` 隔离连接，没有新增会话存储、会话监听器或调度逻辑。

| 行为 | 本次实现与判断依据 |
| --- | --- |
| 建连和请求 | 连接渠道的 `/responses`，使用 Bearer 凭据、DSH 归属头和 Codex v2 握手标记。插件使用自己的名称和版本。WS 发送 `response.create`、`store:false`，省略 `stream` 和 `background`。HTTP 流式请求使用 `stream:true`。 |
| 渠道与凭据 | 显式覆盖要求地址与密钥成对。宿主凭据服务查不到指定引用时返回配置错误，避免转用同名环境变量。OAuth、带自定义请求头的渠道交还原适配器。SSE 且 Fast 关闭时沿用原适配器。 |
| 请求内容 | 保留指令、开发者消息、文本、图片、文件引用和函数结果顺序。支持 DSH 原生复合工具 ID、模型推理档位映射和 Fast。无法表达的停止序列返回 `UNSUPPORTED_OPTION`。 |
| 增量续接 | 渠道、端点、凭据、会话和用途决定可用连接。请求参数及历史前缀均匹配时传 `previous_response_id` 和新增输入。历史改写、工具或模型变化后发送完整输入。缺少会话标识时禁用增量续接。 |
| 并发与回收 | 一次调用独占一条连接。并发结束后优先选择匹配的历史前缀。每组最多保留 2 条空闲连接，全局最多 32 条。空闲 3 分钟或连接年龄达到 50 分钟后停止复用。取消、流中断、响应 ID 冲突、异常帧会使当前连接失效。 |
| 流式输出 | 按输出项和内容位置关联增量，支持拒答、推理摘要、函数参数和只含最终快照的响应。终态快照补齐缺失内容，忽略终态后的事件。与来源匹配时通过 DSH 的 `replayState` 回传推理密文和消息阶段。 |
| 工具调用 | 原实现会把部分截断的调用标记成 `tool-calls`。现在需要成功终态、有效且唯一的调用 ID、名称和已定稿的 JSON 对象参数。长度截断返回 `max-tokens`。失败或截断时不发出已完成的工具块。 |
| 用量与错误 | 从总输入中扣除缓存读取和写入，避免 DSH 重复计数。保留推理 token 统计。按可用信息传递 HTTP 状态、请求 ID 和建议等待时间，错误消息遮盖当前密钥。 |

## 重试与取消

| 上游结果 | Provider 的动作 |
| --- | --- |
| 初次 WS 握手失败 | 仅 `auto` 可以回退到 SSE。显式 WS 模式返回连接错误。 |
| 明确找不到上一响应，且尚无输出 | 丢弃失效连接，用原始完整输入重新连接一次。失败响应中已含输出时也禁止重发。 |
| 服务端在响应开始前明确报告连接寿命到限 | 新连接上完整发送一次，与上一条共用一次恢复额度。恢复建连失败后不会再补发 HTTP 请求。 |
| 发送后断线、超时、帧损坏、已输出后报错 | 结束本次调用，禁止传输层自动重发。无法确定上游是否已经计费。DSH 配置的请求级重试策略仍独立生效。 |
| DSH 取消请求或卸载插件 | 结束等待，关闭对应传输，返回中止状态。客户端关闭连接无法保证服务端已经停止计算。 |

## 与 Codex CLI 的对照

本机 `codex --version` 返回 `0.177.4`。核对了对应版本的 [客户端续接逻辑](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/client.rs)、[WS 请求结构](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/codex-api/src/common.rs)、[WS 握手和错误处理](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/codex-api/src/endpoint/responses_websocket.rs)及[响应事件映射](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/codex-api/src/sse/responses.rs)。这是源码对照，未用 CLI 调用真实模型。

- 采用 Codex 的同连接增量请求思路。服务端完成的输出也计入待匹配前缀，连接中保留前缀摘要。
- 该版 CLI 的专用 WS 结构带有 `stream` 字段。面向通用 Responses 渠道时遵循 [OpenAI WebSocket 模式](https://developers.openai.com/api/docs/guides/websocket-mode)和[事件定义](https://developers.openai.com/api/reference/resources/responses/websocket-events)，WS 隐式流式返回。
- DSH 的单次生成接口提供一次输入和一个取消信号。并行请求使用独立连接。未启用同连接命名流多路复用、主动预热、生成中追加指令或 Codex 专用中断确认。插件只声明 DSH 函数工具，不执行工具。
- 两个 DSH 版本均对照安装包内 `dsh-llm` 的 `types.ts`、`assembler.ts` 和 `dsh-llm-pi-ai` 的 `replay.ts`、`stream.ts`。未更改 DSH 或 Codex CLI 源码。

## 验证结果

| 检查 | 0.2.2-rc.5 | 0.3.0-rc.4 |
| --- | --- | --- |
| [Provider 联调](../tests/provider.compat.mjs)，真实 Cordis、DSH `prepareCall`、`llm/stream`、消息组装器、Node WebSocket 和本机服务 | 通过 | 通过 |
| 工具续接、辅助请求隔离、旧 ID 恢复、密钥轮换、二进制帧、取消、断线 | 通过 | 通过 |
| 源码安装、配置检查、Web 启动、卸载 | 通过，卸载参数见下文 | 通过，卸载参数见下文 |
| [WebKit 回归](../tests/composer.browser.mjs)，桌面和 iPhone 13 模拟视口的模式切换与刷新 | 通过 | 通过 |

`npm run check` 通过严格类型检查、构建、27 项离线检查和分发入口校验。专项用例见[响应映射](../tests/responses.test.mjs)、[传输](../tests/transport.test.mjs)和[续接](../tests/continuation.test.mjs)。

首次运行 `dsh-plugin-tools compat run` 时，两版均在卸载阶段遇到 pnpm 10.30.3 拒绝 `remove --ignore-scripts`。复测仅在临时测试进程内将该参数转换为 `--config.ignore-scripts=true`，保留禁脚本行为并实际执行卸载及卸载后检查。没有更改全局 pnpm、DSH 或测试工具。

### 复测命令

```sh
npm ci
npm run check
for version in 0.2.2-rc.5 0.3.0-rc.4; do
  dsh-plugin-tools compat exec --version "$version" -- node tests/provider.compat.mjs
  dsh-plugin-tools compat exec --version "$version" -- node tests/composer.browser.mjs
done
dsh-plugin-tools compat run
```

真实公网 WSS、运营商代理、各中转站的握手要求、服务端缓存命中和 Fast 计费均未实测。[真实请求脚本](../tests/continuation-live.mjs)需要显式配置测试端点和测试密钥，运行可能产生费用。
