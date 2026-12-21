# Codex WS · DSH Web

为每个 OpenAI Responses 提供商单独配置传输方式和加速模式。

[![DSH >=0.2.2-rc.5 <0.3.0-0 || 0.3.0-rc.4](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C0.3.0--0%20%7C%7C%200.3.0--rc.4-6d28d9)](docs/compatibility.md)

## 安装

在 DSH「插件 → 发现 → 管理索引源」添加[开发版索引](https://raw.githubusercontent.com/over04/plugin-index/main/dsh-index-dev.json)，搜索 **Codex WS** 并安装。也可用以下命令安装。

```sh
dsh plugin --profile web add git+https://github.com/over04/dsh-codex-ws.git#dev
```

安装后重启 DSH Web。[查看兼容性记录](docs/compatibility.md)

## 使用

打开 **设置 → 模型**，在已配置 **OpenAI Responses** 协议和 API 密钥的提供商旁点击 **编辑**。

| 截图 | 操作 |
| --- | --- |
| <a href="docs/screenshots/fast.webp"><img src="docs/screenshots/fast.webp" alt="提供商编辑中的传输方式与加速模式" width="280"></a> | **传输方式**可选 WebSocket、SSE 或 WS 优先。WS 优先在建连失败时回退到 SSE。<br>**加速模式**可选禁用、Fast 或 Ultrafast。 |
| <a href="docs/screenshots/ws.webp"><img src="docs/screenshots/ws.webp" alt="会话中模型名左侧的 WS 标记" width="280"></a> | 在模型名左侧查看 **WS** 或 **SSE**。选择 WS 优先后，首次请求前显示 WS，发起请求后显示实际使用的方式。 |

选项切换后自动保存，从下一次请求生效。同一提供商下的所有模型共用设置。
