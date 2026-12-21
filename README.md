# Codex WS · DSH Web

在电脑或手机的输入框里切换 GPT 模型的 WS、SSE 和 Fast 模式。

[![DSH >=0.2.2-rc.5 <0.3.0-0 || 0.3.0-rc.4](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C0.3.0--0%20%7C%7C%200.3.0--rc.4-6d28d9)](docs/compatibility.md)

## 安装

在 DSH 的「插件 → 发现 → 管理索引源」添加[开发版索引](https://raw.githubusercontent.com/over04/plugin-index/main/dsh-index-dev.json)，搜索 **Codex WS** 并安装。也可以从命令行安装开发版。

```sh
dsh plugin --profile web add git+https://github.com/over04/dsh-codex-ws.git#dev
```

重启 DSH Web，选择 OpenAI 或兼容渠道的 GPT 模型。默认沿用当前渠道的地址和密钥。[查看兼容性记录](docs/compatibility.md)

## 使用

| 输入框开关 |
| --- |
| **WS / SSE**　默认使用 WebSocket。点击 **WS** 切到 SSE，再点一次切回。<br><a href="docs/screenshots/ws.webp"><img src="docs/screenshots/ws.webp" alt="模型选择器旁的 WS 开关" width="240"></a> |
| **Fast**　点击请求优先处理，亮起表示已开启。默认关闭，服务商可能额外收费。<br><a href="docs/screenshots/fast.webp"><img src="docs/screenshots/fast.webp" alt="SSE 模式下已开启 Fast" width="240"></a> |

两个开关对所有支持的会话生效，从下一次请求开始，重启后保留。

- **第三方渠道**需要在 `llm-pi-ai` 中使用 `openai-responses` 或 `openai-completions`，通过 `apiKeyEnv` 配置密钥。
- **服务不支持 WS 或 Fast 时**，切到 SSE 并关闭 Fast，即可使用渠道原有的传输方式。
