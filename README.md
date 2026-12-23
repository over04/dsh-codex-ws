# DSH Codex WS

在 DSH Web 中按渠道配置传输、加速和远程压缩，按模型开放视频输入和 Persistent 持续推理。

[![DSH Web](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Web-2563eb)](#功能)
[![Git 安装](https://img.shields.io/badge/%E5%AE%89%E8%A3%85-Git-047857)](#git-安装)
[![DSH >=0.2.2-rc.5 <=0.3.0-rc.4](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.5%20%3C%3D0.3.0--rc.4-6d28d9)](docs/compatibility.md)

## 功能

| 功能 | 说明与实拍 |
| :--- | :--- |
| **Codex 模式** | 「设置 → 模型 → 编辑提供商 → 高级设置」（旧版称「自定义设置」）。每个 OpenAI Responses 提供商单独开启，默认关闭。打开后展开下列选项，修改自动保存，从下次请求起生效。关闭后由 DSH 原生处理，隐藏连接标记并保留原选择。旧版升级时保留原选择，总开关默认关闭。 |
| **传输与加速** | 传输方式可选 WS 优先（默认）、WebSocket 或 SSE。即使选择 SSE 且不开加速，Codex 模式下仍由插件发送请求。加速模式可选禁用（默认）、Fast 或 Ultrafast。<br><a href="docs/screenshots/fast.webp"><img src="docs/screenshots/fast.webp" alt="高级设置内的 Codex 模式、传输、加速与远程压缩" width="300"></a> |
| **远程压缩** | 在同一位置按渠道启用，默认禁用。自动压缩、`/compact` 和上下文超限恢复沿用 DSH 的触发时机，跳过本地工具结果裁剪与文本摘要。优先使用 Codex V2；仅当渠道明确拒绝 `compaction_trigger` 时改用 `/responses/compact`。远程失败时保留原历史，不回退到本地摘要。 |
| **提示缓存时长** | 默认跟随渠道，可选 30 分钟或 12 小时，需要渠道支持 `prompt_cache_options.ttl`。 |
| **推理面板** | 所有模型共用新版面板。点击会话中的模型名，拖动蓝色滑块、点按轨道或滚动选档。松手后吸附到最近一档，右上角的回转箭头恢复默认值。推理等级固定时显示锁图标。`dsh-claude-style` 的独立推理按钮也使用此面板。 |
| **视频输入** | 开启 Codex 模式后，在「模型 → 展开目标模型 → 输入类型」勾选「视频」。将 MP4 或 WebM 拖入、粘贴或选入附件栏；也可以用 `@` 选中工作区视频，再点「作为视频分析」。点击封面播放，点击回复中的时间戳或展开片段记录可跳转回看。 |
| **Persistent 持续推理** | 开启 Codex 模式后，在同一提供商的「模型」列表展开目标模型，打开「推理等级」下方的「Persistent 模式」，该模型的面板才会显示 **∞**。点击 **∞** 进入持续推理，再点一次恢复原档位。也可以按住 **∞** 向左拖动，或直接在紫色轨道上选档，退出持续推理并使用所选档位。 |
| **连接状态** | 开启 Codex 模式后，模型名称左侧显示 WS 或 SSE。WS 优先模式下，首次请求前显示 WS，随后显示实际使用的传输方式。<br><a href="docs/screenshots/ws.webp"><img src="docs/screenshots/ws.webp" alt="会话连接状态实拍" width="300"></a> |

所有模型的 Persistent 开关默认关闭，按提供商和模型 ID 分开保存。会话开启时，原生界面在 WS 或 SSE 标记旁显示 ∞；`dsh-claude-style` 在独立的推理按钮上显示 ∞。刷新页面保留选择；新会话默认关闭。撤销模型许可、关闭 Codex 模式或重启插件会清除对应会话的启用状态。

视频设置按提供商和模型 ID 单独保存。OpenAI 官方端点上的 `gpt-6.3-astra` 默认勾选，其他渠道按实际能力手动开启。当前模型未启用视频时，发送才提示切换，草稿和附件原样保留。

单个视频上限 512 MB。发送时，原文件上传到当前渠道的 Files 接口，模型通过 [Responses 视频理解](https://developers.openai.com/api/docs/guides/tools-video-understanding) 按需读取画面和声音。渠道须同时支持 Files 上传、文件到期参数和托管 `video_read`。插件请求上游文件 24 小时后过期；本次运行中同会话在同一渠道追问时复用有效文件 ID。本地回放使用 DSH 的会话附件。

上游需要支持 [Responses API 的 Persistent 推理](https://developers.openai.com/api/docs/guides/persistent-reasoning)。启用后使用托管时钟和 24 小时推理时限，不同时发送固定推理等级。到期不会自动续期。

远程压缩使用当前渠道的模型、地址和凭据。加密检查点随会话保存，仅在匹配原提供商、模型、端点和配置来源时回放。只关「远程压缩」仍能回放已有检查点；关闭「Codex 模式」后，DSH 原生请求只使用检查点中的可读文本。

同一轮工具执行期间自动压缩时，插件沿用当前轮次和上游路由。空间足够且工具调用已全部配对时，压缩范围包含最近完成的工具步骤。检查点后的首个请求发送新窗口，再从新的回答增量续接。

## WS 优先的恢复行为

- 对话使用健康的 WS 连接，空闲时间不触发额外保活或主动重建。连接已断开或被服务端回收时，新连接发送当前完整上下文（包括压缩检查点），不携带旧响应 ID。全量发送仍可命中上游缓存。
- WS 默认最多重试 5 次；重试耗尽、握手 HTTP 426、帧超过协商上限或关闭码 1009 时回退到 SSE。该运行中的会话保持 SSE；实际卸载并重新加载会话后重新尝试 WS，刷新前端页面不重置。
- SSE 建连失败时，HTTP 请求默认重试 4 次。主会话仍无法解析域名或建立连接时，按 5、10、20、40、60 秒的间隔继续尝试，之后每次最多等待 60 秒。网络恢复后自动继续；标题等辅助任务保持有限重试。
- 已收到模型输出、工具调用或用量时，不自动重放该次生成。取消请求会一并取消重连和等待。
- 手动选择 **WebSocket** 或 **SSE** 会固定协议，升级保留原选择。只有 **WS 优先** 使用上述自动降级策略。

运行时无需安装 Codex CLI、Rust 或额外服务。

## Git 安装

```sh
dsh plugin --profile web add git+https://github.com/over04/dsh-codex-ws.git#dev
```

[兼容性报告](https://github.com/over04/dsh-codex-ws/blob/dev/docs/compatibility.md) · [插件图标](https://github.com/over04/dsh-codex-ws/blob/dev/docs/icon.svg) · [插件索引](https://github.com/over04/plugin-index)
