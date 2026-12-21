# DSH Codex WS

在 DSH Web 中按 OpenAI Responses 提供商设置传输方式、加速模式和 Codex 远程压缩。

[![DSH Web](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Web-2563eb)](#功能)
[![Git 安装](https://img.shields.io/badge/%E5%AE%89%E8%A3%85-Git-047857)](#git-安装)
[![DSH >=0.2.2-rc.5 <=0.3.0-rc.4](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C%3D0.3.0--rc.4-6d28d9)](docs/compatibility.md)

## 功能

| 功能 | 说明与实拍 |
| :--- | :--- |
| **传输与加速** | 「设置 → 模型 → 编辑」支持为各个 OpenAI Responses 提供商单独设置 WS 优先（默认）、WebSocket 或 SSE。加速模式分为禁用（默认）、Fast 和 Ultrafast。升级保留已有选择。设置自动保存，同一提供商下的模型从下一次请求起生效。<br><a href="docs/screenshots/fast.webp"><img src="docs/screenshots/fast.webp" alt="传输方式和加速模式实拍" width="300"></a> |
| **远程压缩** | 在同一位置按渠道启用，默认禁用。自动压缩、`/compact` 和上下文超限恢复沿用 DSH 的触发时机，跳过本地工具结果裁剪与文本摘要。优先使用 Codex V2；仅当渠道明确拒绝 `compaction_trigger` 时改用 `/responses/compact`。远程失败时保留原历史，不回退到本地摘要。 |
| **连接状态** | 模型名称左侧显示 WS 或 SSE。WS 优先模式下，首次请求前显示 WS，建连失败时回退至 SSE，随后显示实际传输方式。<br><a href="docs/screenshots/ws.webp"><img src="docs/screenshots/ws.webp" alt="会话连接状态实拍" width="300"></a> |

远程压缩使用当前渠道的模型、地址和凭据。加密检查点随会话保存，仅在匹配原提供商、模型、端点和配置来源时回放。关闭开关后，已有检查点仍可回放，新压缩恢复 DSH 默认方式。

## Git 安装

```sh
dsh plugin --profile web add git+https://github.com/over04/dsh-codex-ws.git#dev
```

[兼容性报告](https://github.com/over04/dsh-codex-ws/blob/dev/docs/compatibility.md) · [插件图标](https://github.com/over04/dsh-codex-ws/blob/dev/docs/icon.svg) · [插件索引](https://github.com/over04/plugin-index)
