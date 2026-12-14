# komo core

komo core 是从头写的个人助手 harness：模型调用用 [pi-ai](https://github.com/earendil-works/pi)，其余的循环、工具、上下文、记忆、runtime、追踪都自己写，每一版只加一样东西，并且在 Langfuse 里能看到它的效果。架构上参考 OpenMausBot（拆解见 [openmausbot-notes.md](openmausbot-notes.md)），只用一个 agent，任务输出太长时再临时开子 agent。

## 开始

```bash
npm install
npm run obs:up        # 起 Langfuse（docker compose，项目名 komo），界面 http://localhost:3200，账号密码见 docker-compose.yml
npm run chat          # 命令行对话，模型和 Langfuse 读 .env；文件工具只能动 KOMO_FS_ROOT，默认是仓库里的 sandbox/
npm test
npm run obs:down      # 停 Langfuse，数据留在 komo_langfuse-* 卷里
```

`.env` 要有 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`（或 `KOMO_MODEL`），以及 `LANGFUSE_HOST=http://localhost:3200` 和 `LANGFUSE_PUBLIC_KEY`、`LANGFUSE_SECRET_KEY`。Langfuse 第一次启动时用这对 key 建项目 komo，没写就用 `pk-lf-komo-local` / `sk-lf-komo-local`。

## 迭代

| 版本 | 加了什么 | 学的是什么 |
|---|---|---|
| v0 | 自己写的 agent 循环、工具定义和参数校验、命令行对话、每轮一条 Langfuse trace | 一轮对话里模型和工具怎么来回；trace、generation、tool 三层观测 |
| v1 | MCP 客户端：工具从 MCP 服务来，先接文件系统 | 工具协议；工具多了以后怎么选 |
| v2 | 会话存盘、分段上下文（稳定段和可变段）、历史太长时折叠 | 缓存命中、上下文预算 |
| v3 | 记忆：`MEMORY.md`、`remember` 工具、轮后抽取 | 什么该记、怎么防止记错 |
| v4 | runtime：收件箱、忙时排队、定时任务和回访 | 输入不只是用户消息 |
| v5 | 网页，风格和 Lab 一致 | |
| v6 | 评测：记忆用例、工具选择用例，再对接公开 bench | 怎么证明改动有效 |

## v0

```
cli.ts            读一行 → runTurn → 流式打印 → 历史接着用
└─ runTurn        loop.ts：最多 maxSteps 步
   ├─ 调模型       models.stream(model, {systemPrompt, messages, tools})，文本增量推给 onEvent
   ├─ 没有工具调用  这一轮结束，最后一条回复就是答案
   └─ 有工具调用    逐个 validateToolCall 校验参数 → tool.run → 结果超过 16000 字截断 → toolResult 塞回 messages → 下一步
```

一轮在 Langfuse 里是一条 trace：

```
turn                trace：session、用户输入、最终回复
├─ generation       每次模型调用：输入消息、输出、token 用量、首 token 时间
├─ get_time         tool 观测，名字取 gen_ai.tool.name：参数、结果、是否出错
└─ generation
```

## v1

```
cli.ts              启动时 fsRoot() → loadMcp([filesystemServer(root)]) → 内置工具和 MCP 工具合在一起交给 runTurn
└─ loadMcp          mcp.ts：每个服务一个子进程（stdio），并行连，连不上的记下错误跳过
   └─ connectMcp    client.connect → listTools（翻页）→ 每个工具变成 ToolDef
      ├─ name        <server>__<tool>，例如 fs__write_file
      ├─ parameters  服务给的 JSON Schema 原样用，validateToolCall 照样校验和转类型
      └─ run         callTool → 文本内容用换行拼起来；isError 就抛，循环把错误交回模型
```

文件系统服务是官方的 `@modelcontextprotocol/server-filesystem`，根目录取 `KOMO_FS_ROOT`，没给就是仓库里的 `sandbox/`，家目录和它的上级目录直接拒绝。测试用 SDK 的 `InMemoryTransport` 接一个进程内的假服务，不起子进程也不走网络。

在 Langfuse 里还是一轮一条 trace，MCP 工具和内置工具一样是 tool 观测，名字带服务前缀，metadata 里的 `source` 区分来源：

```
turn
├─ generation
├─ fs__list_directory   source: mcp:fs
├─ generation
├─ get_time             source: builtin
├─ generation
├─ fs__write_file       source: mcp:fs
└─ generation
```
