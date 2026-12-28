# Komo 架构

[返回使用说明](../README.md) · [桌面交互和搜索](desktop.md)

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
 工具     agents 服务：记忆 · 定时 · 委派 · 用户的 MCP（每个会话一个 token，只在运行时有效）
```

```text
src/
├─ surfaces/   界面：命令行、网页、desktop/（设置、账号、MCP 管理）
├─ runtime/    一轮的前后：队列、会话、审批、引擎选择、委派、定时
├─ engines/    三个引擎的适配和登录
├─ music/      扒谱：下载、听音分析、识别、乐谱、给助手的工具和两篇技能
├─ memory/     存储、召回、工具、自动整理
├─ harness/    Pi 的循环、上下文、压缩；prompts/ 放三段长提示词
├─ mcp/        连接外部 MCP；agents/ 把 Komo 的工具交给每个引擎
├─ tools/      工具定义、文件、bash、联网、权限
└─ shared/     路径、时间、追踪等公用小件
```

上层可以导入下层，反过来不行，由 [`test/architecture.test.ts`](../test/architecture.test.ts) 检查。

| 想改什么 | 从哪里开始 |
|---|---|
| 一轮怎么跑 | [`runtime/app.ts`](../src/runtime/app.ts) 的 `turn()` |
| 加一个引擎 | 实现 [`engines/contract.ts`](../src/engines/contract.ts)，在 [`engines/index.ts`](../src/engines/index.ts) 和 [`shared/engine-id.ts`](../src/shared/engine-id.ts) 登记 |
| Agent 循环与压缩 | [`harness/loop.ts`](../src/harness/loop.ts)、[`harness/compact.ts`](../src/harness/compact.ts) |
| 提示词 | [`harness/prompts/`](../src/harness/prompts)；工具说明写在各工具旁边 |
| 队列与恢复 | [`runtime/turn-store.ts`](../src/runtime/turn-store.ts)、[`runtime/admission.ts`](../src/runtime/admission.ts) |
| 扒谱的提示词、听音分析 | [`music/transcribe.ts`](../src/music/transcribe.ts)、[`music/audio.ts`](../src/music/audio.ts) |
| 助手能对谱做什么 | [`music/tools.ts`](../src/music/tools.ts) |
| 权限与沙盒 | [`tools/permission.ts`](../src/tools/permission.ts)、[`tools/shell.ts`](../src/tools/shell.ts) |

## 关键取舍

| 选择 | 换来 | 代价 |
|---|---|---|
| 复用 Codex / Claude Code | 成熟的编码能力和订阅额度 | 控制不了它们内部的上下文压缩 |
| 中断后不自动重跑 | 有副作用的操作不会被重复执行 | 需要人核对一次 |
| 同一时间只跑一轮 | 两个 agent 不会同时改一份文件 | 委派的子任务也是串行 |
| 记忆用 Markdown，不用向量库 | 可读、可改、可核对 | 主题笔记超过 4000 字后靠关键词，近义词可能漏 |
| 记忆放在用户消息前，不进系统提示词 | 记忆变化不影响系统提示词的缓存 | 折叠后要重新放一次 |
| 窗口用到 80% 就折叠，最多 400k（仅 Pi） | 长对话的成本和延迟有上限 | 早期细节只剩摘要，原文仍在磁盘 |
