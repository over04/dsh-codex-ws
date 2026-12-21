# Codex WS 开发

## 插件接入

- [宿主](../src/index.ts)保留 Cordis 的 `codex-ws` 标识、`/codex-ws/state` 路由和 `$DSH_HOME/codex-ws/state.json`。包名和 Web 模块名都是 `dsh-codex-ws`。
- [渠道选择](../src/host/providers.ts)从 `llm/listConfigurableProviders` 和脱敏设置确定路由，仅接管明确配置 `openai-responses` 的 API Key 渠道。[配置](../src/host/config.ts)按请求读取，覆盖地址和密钥必须成对。密钥仅供宿主使用。默认 WS 优先。SSE 且禁用加速与远程压缩、没有远程检查点时交还原适配器。
- [压缩接入](../src/host/compaction.ts)通过 `agentPresets.serviceFor()` 获取 Web 预设隔离组中的服务，同一实例只接管一次，最后一个 Agent 离开或卸载时复原。宿主直接提供服务时仍用 `ctx.inject()`。开关独立于会话保存。[远程请求](../src/features/compact.ts)优先 Codex V2，仅明确拒绝触发项时使用独立压缩接口。[检查点](../src/features/checkpoint.ts)随 DSH 摘要块保存，按来源匹配后重放。
- [请求](../src/features/responses.ts)处理文件、图片、工具与推理档位。[事件映射](../src/features/mapper.ts)输出 DSH 的内容块、用量和唯一终态。[回放](../src/features/replay.ts)只从匹配的来源恢复推理密文与消息阶段。图片依赖宿主附件服务。模型仅支持文本时使用占位内容。
- [传输](../src/features/transport.ts)仅在建连失败时允许 auto 回退。连接按渠道、端点、凭据、会话标识与用途隔离。启用提示缓存且有会话标识时，插件的 Codex V2 压缩复用对话缓存键和空闲连接，沿用请求头中的推理档、温度及输出上限。仅当上次输入和输出逐项一致、配置相同时，使用[增量续接](../src/features/continuation.ts)发送新增项和触发项。手动压缩若只保留最后一条回答，还须核对回答来源、同连接响应 ID 和内容；不扩大 DSH 的替换区间。没有匹配基线时全量发选区，响应 ID 明确失效且无输出时按原逻辑输入全量重试一次。压缩响应不建立对话基线，DSH 原生压缩及其他辅助请求仍按用途隔离。
- [Web 适配](../src/client/adapter.ts)通过 `settings.models.provider-card` 在编辑提供商时显示选项。[状态路由](../src/host/state.ts)按提供商 ID 持久化选择。两个目标版本的插槽都没有编辑标志，[界面](../src/client/index.ts)通过同一行的编辑器和协议选项控制可见性。
- 会话在 `conversation.input.right` 读取 `modelDirectories` 的当前选择。WS 优先模式通过[状态流](../src/host/status.ts)显示实际传输方式，忽略标题等辅助请求。

## 验证

用 Node.js 24+ 执行 `npm ci && npm run check`。提交 [构建脚本](../scripts/build.ts)生成的两个入口及锁文件。新增安装资源时同步更新 `package.json` 和四个工作流的 `runtime`。

- `npm test` 只跑离线测试，包括路由、提供商配置、状态显示、消息投影、续接和打包入口。
- [压缩联调](../tests/compaction.compat.mjs)使用真实预设注册表、隔离组和压缩服务，模拟会话与远端响应：`dsh-plugin-tools compat exec --version 0.3.0-rc.4 --offline -- node tests/compaction.compat.mjs`。
- [Provider 联调](../tests/provider.compat.mjs)从目标运行时载入 Cordis 和 DSH LLM，在本机 WebSocket 服务上验证打包后的插件。
- [浏览器回归](../tests/composer.browser.mjs)使用临时 Web 配置和本机 WebSocket 与 SSE 服务。先安装 Playwright WebKit，再对两个版本分别运行以下命令。可在脚本名后传入已存在的截图目录。
- `tests/probe.mjs` 和 `tests/continuation-live.mjs` 会发送真实请求并可能计费，默认测试不执行。

```sh
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.3.0-rc.4 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/composer.browser.mjs
dsh-plugin-tools compat exec --version 0.3.0-rc.4 -- node tests/composer.browser.mjs
```
