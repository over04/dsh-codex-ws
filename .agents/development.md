# Codex WS 开发

## 插件接入

- [宿主](../src/index.ts)保留 Cordis 的 `codex-ws` 标识、`/codex-ws/state` 路由和 `$DSH_HOME/codex-ws/state.json`。包名和 Web 模块名都是 `dsh-codex-ws`。
- [渠道选择](../src/host/providers.ts)从 `llm/listConfigurableProviders` 和脱敏设置确定路由。[配置](../src/host/config.ts)按请求读取，覆盖地址和密钥必须成对。密钥仅供宿主使用。SSE 且 Fast 关闭时交还原适配器。
- [请求](../src/features/responses.ts)处理文件、图片、工具与推理档位。[事件映射](../src/features/mapper.ts)输出 DSH 的内容块、用量和唯一终态。[回放](../src/features/replay.ts)只从匹配的来源恢复推理密文与消息阶段。图片依赖宿主附件服务。模型仅支持文本时使用占位内容。
- [传输](../src/features/transport.ts)仅在建连失败时允许 auto 回退。连接按渠道、端点、凭据、宿主传入的会话标识与请求用途隔离。[增量续接](../src/features/continuation.ts)要求同一连接、相同请求配置和完整历史前缀。
- [Web 适配](../src/client/adapter.ts)注入 `conversation.input.right`，订阅 `modelSelection`。缺少插槽或会话投影时保留原界面。

## 验证

用 Node.js 24+ 执行 `npm ci && npm run check`。提交 [构建脚本](../scripts/build.ts)生成的两个入口及锁文件。新增安装资源时同步更新 `package.json` 和四个工作流的 `runtime`。

- `npm test` 只跑离线测试，包括路由、开关、消息投影、续接和打包入口。
- [Provider 联调](../tests/provider.compat.mjs)从目标运行时载入 Cordis 和 DSH LLM，在本机 WebSocket 服务上验证打包后的插件。详见[验证报告](../docs/responses-websocket.md)。
- [浏览器回归](../tests/composer.browser.mjs)使用临时 Web 配置和本机占位端点。先安装 Playwright WebKit，再对两个版本分别运行以下命令。可在脚本名后传入已存在的截图目录。
- `tests/probe.mjs` 和 `tests/continuation-live.mjs` 会发送真实请求并可能计费，默认测试不执行。

```sh
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.3.0-rc.4 -- node tests/provider.compat.mjs
dsh-plugin-tools compat exec --version 0.2.2-rc.5 -- node tests/composer.browser.mjs
dsh-plugin-tools compat exec --version 0.3.0-rc.4 -- node tests/composer.browser.mjs
```
