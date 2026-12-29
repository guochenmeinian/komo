# Komo

Komo 是一款面向吉他练习的个人助手。把 PDF、吉他谱和演奏视频放在同一段对话里，选中正在练的地方提问，记录速度和进度，下次从那里继续。

[桌面使用指南](docs/desktop.md) · [配置、权限与数据](docs/configuration.md) · [架构与开发](docs/architecture.md)

## 第一次运行

需要 Node.js 22.19 或更高版本。桌面端主要在 macOS 上验证。

```sh
npm ci
npm run desktop
```

在「设置 → AI」中接入模型。Komo 支持 Pi、Codex 和 Claude Code。阅读扫描谱和截图需要支持图片的模型。只在本地翻谱时无需配置视频工具。

要从 Finder 或 Dock 启动，在 macOS 上运行 `npm run app`，然后打开「应用程序」里的 Komo。这个启动器直接加载当前仓库，移动项目目录、更换 Electron 或更新图标后需要重新生成。

## 试一次完整的练习

1. 按 **⌘O** 打开两页练习谱，翻到第 2 页。问「这两页的节奏有什么区别？」时，Komo 默认附上两页，并标记正在阅读的页面。
2. 框选难弹的四小节，问「换把时哪里可以保留手指？」。这次只引用选区。也可以按 **⌘⇧S** 截取窗口中的指板和谱面一起问。

每条消息最多附四张谱面图片。长文档可以在问题中指定页码。多份资料的固定引用、搜索范围和快捷键见[桌面使用指南](docs/desktop.md)。

## 视频跟练

可导入有权使用的本地视频，或粘贴可访问的 YouTube 链接。分析需要 `ffmpeg` 和 ChatGPT 登录（`npx codex login`），在线导入还需要 `yt-dlp` 或 `uv`。视频识别与当前聊天引擎分开配置，音频和画面片段会发送给识别服务。

目前针对最长 12 分钟的六弦吉他演奏。静态封面视频可能只提供播放。生成结果需要对照原声核实，黄色数字表示置信度较低。拖选小节可以带着提问、循环、降速，或让 Komo 只重听这几小节。推弦、滑弦、击勾弦和揉弦的标记见[核对演奏技巧](docs/desktop.md#核对演奏技巧)。

## 开发

| 命令 | 用途 |
|---|---|
| `npm run desktop:dev` | 启动桌面开发模式，按 ⌘⇧R 刷新界面 |
| `npm run web` / `npm run chat` | 启动网页端或命令行对话 |
| `npm run typecheck` / `npm test` | 类型检查和自动化测试 |
| `npm run mcp:check -- <名称>` | 检查连接的 MCP 服务 |
| `npm run obs:up` / `npm run obs:down` | 用 Docker 启停可选的 Langfuse 追踪 |

按需参考 [.env.example](.env.example) 创建本地 `.env`。会话和附件默认存放在项目的 `data/`，macOS 视频库默认位于 `~/Library/Application Support/Komo/songs/`。密钥、会话和练习资料请保留在本机。
