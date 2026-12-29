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
├─ memory/     技能库（随应用提供的两篇在仓库根目录 skills/）；长期记忆由 runtime/hindsight.ts 管理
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
