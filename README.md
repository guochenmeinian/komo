# komo core

komo core 是从头写的个人助手 harness：模型调用用 [pi-ai](https://github.com/earendil-works/pi)，其余的循环、工具、上下文、记忆、runtime、追踪都自己写，每一版只加一样东西，并且在 Langfuse 里能看到它的效果。架构上参考 OpenMausBot（拆解见 [openmausbot-notes.md](openmausbot-notes.md)）。当前由单个 agent 直接调用工具并处理结果。

## 开始

```bash
npm install
npm run obs:up        # 起 Langfuse（docker compose，项目名 komo），界面 http://localhost:3200，账号密码见 docker-compose.yml
npm run chat          # 命令行对话，模型和 Langfuse 读 .env；文件工具只能动 KOMO_FS_ROOT，默认是仓库里的 sandbox/
npm run chat -- --continue   # 接着最近一个会话；--session <id> 接着指定会话
npm run chat -- --mode ask   # 权限模式 ask / auto / full，默认 auto
npm run desktop       # 启动 Electron 桌面端，继续最近的会话；--new 开新会话
npm run desktop:obs   # 等 Docker 里的 Langfuse 健康检查通过后，再打开桌面端
npm run web           # 网页 http://localhost:3300，默认接着最近一个会话；--new 开新会话，KOMO_PORT 换端口
npm test
npm run obs:down      # 停 Langfuse，数据留在 komo_langfuse-* 卷里
```

`.env` 要有 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`（或 `KOMO_MODEL`），以及 `LANGFUSE_HOST=http://localhost:3200` 和 `LANGFUSE_PUBLIC_KEY`、`LANGFUSE_SECRET_KEY`。Langfuse 第一次启动时用这对 key 建项目 komo，没写就用 `pk-lf-komo-local` / `sk-lf-komo-local`。

## 桌面端

桌面窗口从 Electron 加载本地界面资源。渲染进程通过 preload 发送消息和操作，主进程直接订阅 Komo 核心的事件。左侧可以搜索和切换会话，中间显示消息、工具步骤和权限确认，右侧工作面板可以回看每步的参数与结果，也能查看定时任务、记忆、文件和工具。桌面端与命令行、网页共用会话目录，Langfuse 会话标记为 `desktop:<会话 id>`。

桌面端的新会话从空白草稿开始，一轮对话保存后才进入历史。会话行右侧的删除按钮会将历史移动到 `data/sessions/trash/`，使用 `KOMO_DATA_DIR` 时以该目录为准。要恢复，把对应的 JSONL 文件移回 `sessions/`。

装好 Docker 和 Node.js 后，可以从 `.env.example` 创建 `.env` 并填写模型配置，再执行 `npm run desktop:obs`。Langfuse 在容器里运行，Electron 在本机运行。桌面侧栏有「Langfuse 追踪」入口，默认地址为 `http://localhost:3200`。

例如在 `ask` 模式下要求 Komo 把本周待办写进 `todo.md`，写入工具会先出现在对话的步骤中，输入框上方会显示权限确认。允许后可以在右侧查看工具结果，再切到「文件」核对 Markdown 内容，或在系统文件管理器里定位文件。macOS 上关闭窗口后，Komo 会留在后台处理定时任务。用 `⌘Q` 退出。

## 迭代

| 版本 | 加了什么 | 学的是什么 |
|---|---|---|
| v0 | 自己写的 agent 循环、工具定义和参数校验、命令行对话、每轮一条 Langfuse trace | 一轮对话里模型和工具怎么来回；trace、generation、tool 三层观测 |
| v1 | MCP 客户端：工具从 MCP 服务来，先接文件系统 | 工具协议；工具多了以后怎么选 |
| v2 | 会话存盘（JSONL）、分段上下文（稳定段和可变段）、历史太长时折叠 | 缓存命中、上下文预算 |
| v3 | 记忆：`MEMORY.md`、`remember` 工具、轮后抽取 | 什么该记、怎么防止记错 |
| v4 | 权限和沙盒：工具分 ask / auto / full 三档，写操作先问；以后的 shell 工具跑在操作系统沙盒里 | 让 agent 动手又不闯祸 |
| v5 | runtime：收件箱、忙时排队、定时任务和回访 | 输入不只是用户消息 |
| v6 | 网页：命令行和网页共用一个核心，网页左边对话、右边"komo 的电脑"显示每次工具调用 | 界面和核心分开；事件流；本机服务的安全 |
| v7 | 评测：记忆用例、工具选择用例，再对接公开 bench | 怎么证明改动有效 |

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

## v2

```
cli.ts                 打开会话 → 每轮：compact 检查 → runTurn(history = session.view()) → 新消息追加进会话
├─ session.ts          data/sessions/<id>.jsonl，只追加：meta、message、compaction 三种条目
│  └─ view()           最近一次 compaction 的摘要 + firstKeptId 之后的原始消息；没折叠过就是全部
├─ context.ts          稳定段：系统提示词，一次启动内不变；可变段：[now: 2026-12-14 周一 16:25 Asia/Shanghai] 拼在用户消息前面
└─ compact.ts          上下文超过阈值（默认窗口 80%）时折叠
   ├─ contextTokens    最后一次模型回复的真实用量（输入 + 缓存 + 输出）；刚折叠完没有回复时用估算
   ├─ findCut          从最新往回攒够 keepTokens（默认 20000），停在用户消息上，工具调用和结果不拆开，最后一轮整轮保留
   ├─ summarize        一次模型调用，六节：Goal、Constraints & preferences、Progress、Key decisions、Next steps、Critical context；上次的摘要一起合并
   └─ 保护             摘要不比原文短就不存，这次启动内不再自动折
```

会话文件的样子，原始消息永远不删，模型看到的是 c15 的摘要加上 m14 之后的原文：

```
{"type":"meta","id":"a5e6bb8b","ts":...,"model":"turing/gpt-5.4-mini"}
{"type":"message","id":"m1","ts":...,"message":{"role":"user","content":"[now: 2026-12-14 周一 16:25 Asia/Shanghai]\n我叫阿明…"}}
…
{"type":"compaction","id":"c15","ts":...,"summary":"## Goal\n- 为阿明的 komo 项目…","firstKeptId":"m14","tokensBefore":2041,"tokensAfter":...}
```

阈值可以用 `KOMO_COMPACT_TOKENS`、`KOMO_KEEP_TOKENS` 调小来演示；`/compact` 手动折，`/sessions` 列最近的会话。阈值比较的是含系统提示词和工具定义的真实用量，`keepTokens` 只算消息本身。

在 Langfuse 里，同一个会话重启多少次都在同一个 Session 下，折叠是夹在两轮之间的一条 compact trace：

```
Session cli:a5e6bb8b
├─ turn        第一次启动
├─ turn
├─ turn
├─ turn        第二次启动（--continue）
├─ compact     第三次启动，这一轮之前先折叠；属性 komo.tokens_before / komo.tokens_after / komo.messages_summarized
│  └─ generation   摘要调用：输入是被折掉的消息，输出是摘要
└─ turn        折叠后缓存命中仍在（系统提示词和工具定义没变）
```

## v3

```
cli.ts                 每轮：<context> 里放时间，记忆变了才附上记忆 → runTurn → 这一轮没用工具记过东西就做轮后抽取
├─ memory.ts           data/memory/MEMORY.md，一条一行：- m5 [2026-12-14] 用户平时住在杭州 ← "其实我上个月搬去杭州了" (ab612016)
│  ├─ remember         对话中的工具：fact、quote（用户原话）、replaces（替换哪条）
│  ├─ forget           对话中的工具：id、reason；忘掉的移进 archive.md
│  ├─ extractMemories  轮后一次不带工具的模型调用，输入是现有记忆和这一轮的问答，输出 {"facts":[{text, quote, replaces?}]}
│  └─ quoteFound       原话检查：去掉空白后必须是用户某句话的子串，对不上就拒，工具和抽取都过这一关
└─ context.ts          <context> 块拼在用户消息前面；MemoryInjector 记着这个会话放过哪个版本，没变就不再放，折叠后重放
```

记忆不放系统提示词，放在变了之后的那一条用户消息前面，系统提示词照样命中缓存。原话检查只看去掉 `<context>` 之后的用户原话，所以模型不能拿记忆块里的字冒充原话。id 永不复用，归档里用过的也算。`KOMO_MEMORY_EXTRACT=0` 关掉轮后抽取，`/memory` 看当前记忆。

一个例子：第一个会话说"我叫阿明，对花生过敏，平时住在上海"，模型调了三次 `remember`；`/new` 开新会话问"我叫什么？给我推荐一个零食"，答"你叫阿明"，推荐的是海苔；再说"其实我上个月搬去杭州了"，`remember` 带 `replaces=m3`，上海那条进了 archive.md；让它写周末计划时顺口提到"我女儿朵朵喜欢画画"，模型没调工具，轮后抽取记下了 m6、m7。

在 Langfuse 里，轮后抽取是同一个 Session 里紧跟在 turn 后面的一条 memory trace：

```
Session cli:ab612016
├─ turn            我叫什么？给我推荐一个零食
├─ memory          输出 []，这一轮没有值得记的
│  └─ generation
├─ turn            其实我上个月搬去杭州了
│  ├─ generation
│  ├─ remember     source: memory，参数里有 replaces=m3
│  └─ generation
├─ turn            帮我写周末计划…我女儿朵朵喜欢画画
└─ memory          komo.memory.added=2，komo.memory.rejected=0；输出里每条事实带原话
   └─ generation
```

## v4

```
loop.ts                callTool：校验参数 → permit(tool, args) → 允许才 run；拒绝作为错误结果交回模型
├─ permission.ts       风险 read / write / destructive；模式决定哪些要先问
│  ├─ riskOf           ToolDef.risk；MCP 工具来自服务的 annotations（readOnlyHint、destructiveHint）
│  └─ Permissions      问用户：y 这一次 · a 这个会话里这个工具都允许 · n 拒绝
├─ shell.ts            bash 工具，命令跑在 sandbox-exec 里
│  └─ sandboxProfile   不能联网；只能写 sandbox 目录和本用户的系统临时目录；家目录下只能读 sandbox
└─ cli.ts              一个行队列，对话和确认都从它读；/mode 换模式；启动信息里显示权限和沙盒
```

| 模式 | 只读 | 修改（create_directory、remember） | 覆盖或删除（write_file、edit_file、move_file、forget、bash） |
|---|---|---|---|
| ask | 直接执行 | 先问 | 先问 |
| auto（默认） | 直接执行 | 直接执行 | 先问 |
| full | 直接执行 | 直接执行 | 直接执行 |

权限决定做不做，沙盒决定最多能做到什么：full 模式下 bash 不再问，但照样出不了 sandbox 目录、上不了网、读不到家目录里的其他文件。不是 macOS 时不提供 bash，宁可没有也不在沙盒外跑。

一次真实运行：用 bash 数行数，问了，回答 y；改名 weekend.md 要调 move_file，回答 n，模型说明了本来要做什么并问怎么办；建 notes 文件夹是 write，auto 下没问；bash 跑 curl，回答 a，结果 `[exit 6]`，网络被沙盒挡住；`/mode ask` 之后 write_file 也要问。另一次让它"复制一份"，模型调的却是 move_file，确认框里能看出来，这就是 ask 的用处。

在 Langfuse 里，每个 tool 观测的 metadata 多了 permission 和 risk，拒绝的那次是 WARNING：

```
Session cli:b73b1042
├─ turn
│  └─ bash                   permission: approved · risk: destructive · source: sandbox
├─ turn
│  └─ fs__move_file          permission: denied · risk: destructive · level: WARNING
├─ turn
│  └─ fs__create_directory   permission: not-needed · risk: write
├─ turn
│  └─ bash                   permission: always
└─ turn
   └─ fs__write_file         permission: approved（ask 模式）
```

## v5

```
cli.ts                 主循环：inbox.nextTurn() → 用户消息（命令或一轮对话）/ 定时任务（一轮）
├─ runtime.ts          收件箱：用户消息和到期任务都进来，一次只跑一轮
│  ├─ 忙时排队         跑一轮时来的消息排着，结束后再取
│  ├─ 合并             队首连续的用户消息合成一轮（最多 30 条）；定时任务一个一轮；管道输入一行一轮
│  ├─ takeAnswer       权限确认也从这里拿回答
│  └─ keepAlive        输入关了，3 分钟内还有任务到期就再等
├─ schedule.ts         data/tasks.json
│  ├─ schedule_task    prompt、at（本地时间 2026-12-14 17:05）、every_minutes（0 一次，1440 每天）
│  ├─ list_tasks / cancel_task
│  ├─ takeDue          一次性的取出删掉，重复的排到下一次；komo 没开着时错过的只补一次，并标明晚了几分钟
│  └─ taskMessage      [scheduled task t1, 一次, set 12-14 17:03] 提醒用户喝水
└─ 定时器              每 5 秒查一次到期任务；启动时先补错过的
```

定时任务那一轮的"用户消息"以 `[scheduled task …]` 开头，系统提示词说明这不是用户说的、到点了就去做；这句话不算用户原话，不参与记忆的原话检查，也不做轮后抽取。提醒、每天的例行、回访都用同一个 schedule_task。

一次真实运行：说"2 分钟后提醒我喝水"，模型按 `now` 行算出 `at=2026-12-14 17:05` 调 schedule_task；输入结束后 komo 没退出，显示在等这个任务；17:05 到点，自己开了一轮，回复"喝水时间到啦"。

在 Langfuse 里，用户触发和定时触发的 turn 能按 tag 和 metadata 分开：

```
Session cli:…
├─ turn    tags []            trigger: user   mode: auto   输入：2 分钟后提醒我喝水
│  └─ schedule_task           source: schedule · permission: not-needed · risk: write
└─ turn    tags ["schedule"]  trigger: task   task: t1     输入：[scheduled task t1, 一次, set 12-14 17:03] 提醒用户喝水
```

## v6

```
app.ts                 核心：会话、工具、记忆、定时任务、权限、收件箱；post 送消息，answer 回答确认，on 订阅事件
├─ 事件                input → turn_start → text / tool_start / tool_end / approval / approval_done → turn_end → memory
│                      另有 status（折叠中、整理记忆）、compact、error、state（会话、模式、任务、记忆变了）
├─ cli.ts              命令行：把事件打印出来；权限确认的回答从输入里读，再 answer
└─ server.ts           网页后端，只用 node:http，只听 127.0.0.1
   ├─ GET  /api/events     SSE：先发 snapshot（历史、模式、任务、记忆、工具、待确认），之后事件原样转发；state 换成新 snapshot
   ├─ POST /api/send       回复中也能发，进收件箱排队，结束后连续几条合成一轮
   ├─ POST /api/approve    {id, answer: y / a / n}
   ├─ POST /api/mode / new / session / compact / task/cancel
   ├─ GET  /api/files、/api/file?path=   files.ts：只认文件目录里的普通文件，realpath 后必须还在根目录里，跳过隐藏文件，最多 2MB；
   │                       图片按图片返回，其余一律纯文本，带 nosniff 和 CSP sandbox
   └─ 安全                 Host 必须是 localhost / 127.0.0.1 加本端口；POST 必须 application/json；带 Origin 必须同源
web/                   index.html + style.css + app.js，不用框架、不用构建
├─ 最左                会话列表，第一句话当标题，点了切换
├─ 左边                对话；工具调用一行一个，点开在右边看；确认卡片三个按钮；每轮末尾的统计行链到 Langfuse trace
└─ 右边 komo 的电脑     参考 Manus / OpenManus 的布局：默认跟着最新一步，显示参数和完整输出；底下拖动条前后翻；另有定时、记忆、文件、工具四页；
│                      文件页列出文件目录，markdown 渲染、图片直接显示，写过文件的那一步有"预览"按钮
```

OpenManus 的网页在它的 front-end 分支（FastAPI + SSE + 原生 JS），desktop 分支是 Wails + Vue 的桌面版。从里面搬了两样和 komo 有关的：左侧历史列表、产出文件的预览。没搬的：网页里填 API Key（komo 读 `.env`）、多语言、模拟运行 Python。它的 `/download?file_path=` 不限制目录、页面用 innerHTML 直接拼模型输出，komo 的文件接口限定在文件目录，页面上模型输出先转义再渲染。

命令行和网页用同一个 App，所以 v0 到 v5 的东西（折叠、记忆、权限、定时任务）在网页里都一样有，不用写第二遍。会话文件也是同一份，命令行聊过的在网页里能接着聊。Langfuse session 按界面分开：命令行是 `cli:<id>`，网页是 `web:<id>`，turn 的 metadata 带 `channel`。

一次真实运行（会话 cb1de543）：网页里说"在 sandbox 里建一个 shopping.md，列三样周末要买的东西；再 1 分钟后提醒我去买"。fs__write_file 弹出确认卡片，右边同时显示它要写的路径和内容；点允许后写入，接着 schedule_task 排在 17:19；17:19 页面上自己出现 ⏰ 定时任务和提醒。然后连发三句"帮我算一下 37*24""顺便再算 128/7""保留两位小数"：第一句单独一轮，后两句在它回复时排队，结束后合成一轮回答 18.29。刷新页面，历史从会话文件恢复。

```
Session web:cb1de543
├─ turn  channel: web  trigger: user   在 sandbox 里建一个 shopping.md…
│  ├─ fs__write_file                   permission: approved · risk: destructive
│  └─ schedule_task                    permission: not-needed · risk: write
├─ turn  channel: web  trigger: task   tags ["schedule"]  [scheduled task t1, 一次, set 12-14 17:18] 提醒用户去买周末要买的东西
├─ turn  channel: web  trigger: user   帮我算一下 37*24
└─ turn  channel: web  trigger: user   顺便再算 128/7 \n 保留两位小数
```
