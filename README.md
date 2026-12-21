# Codex WS · DSH Web

在电脑或手机的对话输入框里切换 WS、SSE 和 Fast 模式。

[![DSH >=0.2.2-rc.5 <0.3.0-0 || 0.3.0-rc.4](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C0.3.0--0%20%7C%7C%200.3.0--rc.4-6d28d9)](docs/compatibility.md)

## 安装

在 DSH「插件 → 发现 → 管理索引源」添加[开发版索引](https://raw.githubusercontent.com/over04/plugin-index/main/dsh-index-dev.json)，搜索 **Codex WS** 并安装。也可用以下命令安装。

```sh
dsh plugin --profile web add git+https://github.com/over04/dsh-codex-ws.git#dev
```

安装后重启 DSH Web。[查看兼容性记录](docs/compatibility.md)

## 使用

在 DSH 中选择 **OpenAI Responses** 协议，并确认服务商支持 **WebSocket** 连接。

| 截图 | 介绍 |
| --- | --- |
| <a href="docs/screenshots/ws.webp"><img src="docs/screenshots/ws.webp" alt="WS 已开启" width="280"></a> | **WS / SSE**<br>点击切换传输方式，默认使用 WS。 |
| <a href="docs/screenshots/fast.webp"><img src="docs/screenshots/fast.webp" alt="Fast 已开启" width="280"></a> | **Fast**<br>开启后请求优先处理，默认关闭。<br>需服务商支持，可能额外收费。 |

所有会话共用这两个开关。设置从下一次请求生效，重启后保留。
