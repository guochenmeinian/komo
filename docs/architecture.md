# Komo 架构

[返回使用说明](../README.md) · [桌面交互和搜索](desktop.md)

## 桌面工作区

[主进程](../electron/main.mjs)通过 IPC 调用桌面运行时。[资源清单](../electron/assets.mjs)显式列出界面脚本、样式、字体和阅读器依赖。增加界面模块时同步登记，不能直接把整个项目目录开放给渲染进程。

以第 2 页的四小节练习为例，用户框选扫描谱并问「这里怎么换把？」。[阅读器](../electron/renderer/reader.js)把选区存为页面比例坐标，缩放不改变引用范围。[工作区](../electron/renderer/workspace.js)合并固定引用和当前选区，[提问模块](../electron/renderer/study-context.js)生成 PNG 与来源信息。消息内的 `image: 1` 指向第一张附件。[运行时](../src/runtime/study.ts)校验会话目录、文件名和大小后为引擎加载图片。测试应确认换页后引用仍指向正确区域，且不会读取其他会话的附件。

## 从界面到引擎

```text
 桌面 (Electron IPC)    网页 (HTTP + SSE)    命令行      定时 / webhook
          └──────────────────┴───────┬──────────┴──────────────┘
                                     ▼
 App      admission   开始、插话还是排队
          turn-store  SQLite 队列：去重、认领、恢复
          context     稳定的系统提示词 + 每轮变化的 <context>
          permission  风险 × 权限档位 → 放行或询问
                                     ▼
 契约     sendTurn · steer · interruptTurn · respondToRequest → RuntimeEvent
                  ┌──────────────────┼──────────────────┐
                  ▼                  ▼                  ▼
 引擎     Pi（自己写的循环）   codex app-server      Claude Code
                  └──────────────────┼──────────────────┘
                                     ▼
 工具     agents 服务：定时 · 委派 · 用户的 MCP（每个会话一个 token，只在运行时有效）
```

```text
src/
├─ surfaces/   界面：命令行、网页、desktop/（设置、账号、MCP 管理）
├─ runtime/    一轮的前后：队列、会话、审批、引擎选择、委派、定时
├─ engines/    三个引擎的适配和登录
├─ music/      扒谱：下载、听音分析、识别、乐谱、给助手的工具
├─ memory/     技能库（随应用提供的在仓库根目录 skills/）；长期记忆由 runtime/hindsight.ts 管理
├─ harness/    Pi 的循环、上下文、压缩；prompts/ 放三段长提示词
├─ mcp/        连接外部 MCP；agents/ 把 Komo 的工具交给每个引擎
├─ tools/      工具定义、文件、bash、联网、权限
└─ shared/     路径、时间、追踪等公用小件
```

上层可以导入下层，反过来不行，由 [`test/architecture.test.ts`](../test/architecture.test.ts) 检查。

| 想改什么 | 从哪里开始 |
|---|---|
| 一轮怎么跑 | [`runtime/app.ts`](../src/runtime/app.ts) 的 `turn()` 负责队列和会话提交，[TurnOrchestrator](../src/runtime/turn-orchestrator.ts) 管理引擎订阅、流式事件、打断和收尾 |
| 每轮输入与记忆 | [ContextManager](../src/runtime/context-manager.ts) 组装谱面图片、技能、资料和动态上下文。[MemoryCoordinator](../src/runtime/memory-coordinator.ts) 负责查询改写、召回和成功回合的异步写入 |
| 读谱与练习 | [music/desk.ts](../src/music/desk.ts) 在当前会话发起请求，桌面按请求编号回传结果，取消或超时后忽略迟到回复。见[练习流程](practice-workflow.md) |
| 加一个引擎 | 实现 [`engines/contract.ts`](../src/engines/contract.ts)，在 [`engines/index.ts`](../src/engines/index.ts) 和 [`shared/engine-id.ts`](../src/shared/engine-id.ts) 登记 |
| Agent 循环与压缩 | [`harness/loop.ts`](../src/harness/loop.ts)、[`harness/compact.ts`](../src/harness/compact.ts) |
| 提示词 | [`harness/prompts/`](../src/harness/prompts)；工具说明写在各工具旁边 |
| 队列与恢复 | [`runtime/turn-store.ts`](../src/runtime/turn-store.ts)、[`runtime/admission.ts`](../src/runtime/admission.ts) |
| 扒谱的提示词、听音分析 | [`music/transcribe.ts`](../src/music/transcribe.ts)、[`music/audio.ts`](../src/music/audio.ts) |
| 助手能对谱做什么 | [`music/tools.ts`](../src/music/tools.ts) |
| 权限与沙盒 | [`tools/permission.ts`](../src/tools/permission.ts)、[`tools/shell.ts`](../src/tools/shell.ts) |

## 开发与验证

运行 `npm run desktop:dev`，保存后按 ⌘⇧R 刷新渲染界面。改动主进程或预加载脚本需要重启。修改应用图标后用 `npm run app` 重新生成 macOS 包。应用图标使用独立的 1024 px PNG，主体宽约 825 px。界面内的 SVG 保留原来的紧凑布局。

提交前运行 `npm run typecheck` 和 `npm test`。自动化测试使用模拟结果，不验证远程模型或视频平台可用性。手工检查可用两页 PDF，依次测试整份提问、框选、截图取消和切换会话。

## 长会话与曲谱回归检查

桌面初次展示最近 48 条历史记录。滚到顶部点「加载更早的消息」可以继续往前看。已载入的消息保留原节点，历史分页不会改变模型上下文。谱面先绘制靠近视口的行，滚动和跳转时继续补齐。

在 macOS 项目根目录执行以下命令，用临时会话和曲库测试界面。测试不发送消息。输出包括三次长会话切换、120 次合成输入事件、打开曲谱首屏和连续选择 80 个音符的毫秒数。它还会验证全部 600 条消息、分页时的像素偏移和谱尾的第 1,500 个音符。

```bash
node_modules/.bin/electron --user-data-dir="$(mktemp -d /private/tmp/komo-test-XXXXXXXX)" test/desktop-performance.mjs
```

### 播放器回归检查

在装有 ffmpeg 和 libx264 的 macOS 上运行以下命令。测试用独立目录生成 81 秒静音视频，通过 Electron 鼠标事件检查跨小节拖选、播放和暂停时拖动、退出循环、调整助手宽度及换行后光标位置。

```sh
node_modules/.bin/electron --user-data-dir="$(mktemp -d /private/tmp/komo-test-XXXXXXXX)" test/desktop-scrub.mjs
```

## 一轮桌面对话如何选择工具

```mermaid
flowchart TD
  A[输入与引用] --> B[会话调度与引擎选择]
  B --> C[系统提示词及条件性选区指令]
  B --> D[历史或摘要及本轮 context]
  B --> E[引擎工具与会话可用工具]
  C --> F[模型]
  D --> F
  E --> F
  F -->|直接回复| G[显示并保存]
  F -->|工具调用| H[校验参数与权限]
  H --> I[执行或返回拒绝原因]
  I -->|工具结果| F
  I -->|技能正文或工具定义| F
```

[系统提示词](../src/harness/prompts/system.ts)按配置生成。桌面用户消息包含选区资料时（仅有当前笔记路径除外），[ContextManager](../src/runtime/context-manager.ts)追加[阅读指令](../src/runtime/study.ts)。每轮的时间、笔记库、打开的歌曲、个人资料与记忆按可用性注入。技能目录首次、变化或重置后出现，正文由 `skill_read` 按需读取。历史可以经过压缩。桌面「上下文 → 模型看到的内容」预览当前设置，不能复原历史请求。

[App](../src/runtime/app.ts) 先按服务状态和会话设置过滤工具。Pi 加上工作目录、网络和可用的 shell 工具。其他引擎有自己的原生工具。[原生工具目录](../src/tools/catalog.ts)按八类能力分组。基础、文件与网络、展示和读谱直接提供。自动化、视频扒谱、和弦伴奏和技能维护按需提供。工具本身仍由原模块注册，省下的是模型输入中的定义。启用的 MCP 定义达到 20,000 字符时也按需提供。

[工具桥](../src/mcp/agents/bridge.ts)提供分类索引。模型用 `find_tool` 搜中文关键词、类别或确切工具名，每次最多取 5 个定义。再用 `use_tool` 传入工具名和参数。[执行端](../src/mcp/agents/host.ts)解包后，按会话可用清单查找，使用原工具的 schema 校验和权限检查。搜索不授予额外权限。Pi 原生工具与共享工具的直接文本结果上限为 16,000 个 UTF-16 代码单元。超过上限时，[ToolResults](../src/tools/results.ts) 把工具交回的文本缓存在应用数据目录，每轮最多 64 份、合计 32 MiB。模型收到 JSON 预览和本轮有效的句柄，用 `read_result` 按偏移量续读或用 `search_result` 查字面量。命令输出预览保留首尾。正常结束或取消时清理临时文件。工具自身仍可设置文件大小、行数等限制。

动态上下文用 XML 分区，工作区和资料用 JSON 表达，外部文本统一转义。历史记录仍按外层 context 标签剥离。Pi 在生成请求时才附加工具返回的页图，单轮最多八张工具页图。工具历史和追踪只保留文字。

例如，发送「把 1645 加到当前笔记」前，界面保存文件，附上 `kind: note`、标题、路径和 `active: true`。仅路径不会触发读谱提示。Pi 可按绝对路径 `read`，再用 `edit` 精确替换末尾一段并读回核对。空文件可用 `write`。搜索多篇笔记用 `grep`。查询本机 iReal Pro 库则用 `find_tool({query:"ireal_search"})` 获取定义，经 `use_tool` 查询 SQLite 并在界面选曲。

运行 `node --import tsx scripts/tool-workflow.mjs` 可重新生成 `output/komo-workflow.html`，查看示例配置的分类、工具定义与提示词。
