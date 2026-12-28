# Komo

**以音乐为主题的个人助手。** 贴一个 YouTube 链接就能扒出和弦和六线谱，边看谱边和助手聊；平时它也管记忆、日程和你连接的应用。

底下是一个多引擎的 Agent 运行时：模型怎么调工具，交给 Pi、Codex 或 Claude Code；Komo 管循环之外的事：消息不丢、危险操作先问、跨会话记忆、定时主动做事。

TypeScript · Electron · SQLite · MCP · Langfuse ｜ 架构参考 [OpenMausBot](https://github.com/milind-soni/OpenMausBot)

## 能做什么

| | 做法 | 例子 |
|---|---|---|
| **扒谱** | 贴 YouTube 链接或拖视频，和弦、六线谱同时出，谱面开在对话旁边；助手能看谱、改谱、循环几小节、听原声核对 | 选中第 5–6 小节，问「这里怎么按简单点」 |
| **换引擎** | 三个引擎实现同一个契约，共用会话、审批和记忆 | 同一段对话先用 Claude Code 改代码，再换 DeepSeek 写总结 |
| **不丢、不重跑** | 消息先写 SQLite 再执行；中断的一轮等人核对 | 写文件时进程崩了，重开后标成「中断」，不会自动再写一遍 |
| **边跑边改** | 运行中的新消息能插话就插话，否则排队 | 正在查资料时补一句「只看今年的」，当前这轮就能收到 |
| **先问再做** | 风险分三级，权限分三档；Pi 的 bash 另有系统沙盒 | 用 Pi、`auto` 档时，改工作目录里的文件直接做，跑命令先问 |
| **记得住** | Markdown 存储，自动整理的每条都要对得上用户原话 | 说过「对花生过敏」，新会话问「有什么忌口」能答上 |
| **每日简报** | 先用代码读来源，有新记录才问模型；每条都要指向一条真实记录 | 首页卡片：「周报今天下班前要交」，来自 todo.md |
| **学技能** | 做完 8 步以上的事后复盘，写成 SKILL.md；你纠正做法时当场改，都能撤销 | 你说「核对行数前先去重」，「合并 CSV」的第 3 步就改了 |
| **直接看结果** | 表格、图表、图片、文件卡片画在对话里 | 「对比各国销量」得到可排序的表和柱状图 |
| **主动做事** | 定时、webhook、等待条件、回访 | 「每天 9 点从 todo.md 挑三件最急的」 |
| **派活** | 子任务进新会话，结果回到原会话，有深度和次数上限 | 最多 4 层，连续失败 5 次停掉整棵树 |

## 快速开始

需要 Node.js ≥ 22.19，桌面端在 macOS 上验证过。

```bash
npm install
cp .env.example .env
npm run app
```

`npm run app` 会在「应用程序」里生成 Komo.app（macOS），以后双击它就行。它直接用这个文件夹里的代码，改了代码重开就生效；挪了文件夹或升级 Electron 后再运行一次。也可以直接 `npm run desktop`。

扒谱另外需要 `ffmpeg`，以及 `yt-dlp` 或 `uv`（下载 YouTube 用）。识别用 GPT-6.3，走你的 ChatGPT 登录，和聊天选哪个引擎无关；没登录过先运行 `npx codex login`。

在「设置 → AI」里登录 Claude / ChatGPT，或填一个 API key。登录由官方 CLI 完成，要先装好 Claude Code 或 Codex。

| 命令 | 用途 |
|---|---|
| `npm run desktop` / `web` / `chat` | 桌面端 / 网页（`localhost:3300`）/ 命令行 |
| `npm run desktop:dev` | 保存不重启，按 ⌘⇧R 或 Ctrl+Shift+R 手动刷新界面 |
| `npm run obs:up` | 用 Docker 启动 Langfuse（`localhost:3200`） |
| `npm run mcp:check -- <名字>` | 检查一个 MCP 服务能否连上 |
| `npm test` / `npm run typecheck` | 测试 / 类型检查 |

## 在同一段对话里工作和练琴

桌面端默认打开对话。按 ⌘O 多选 PDF、文本 TAB、Guitar Pro 或视频，在标签页中切换。框选 PDF 后点引用旁的「＋」，可以与另一份谱一起提问。点侧栏资料库里的曲谱，当前对话和草稿会保留。输入框上方显示正在引用的曲谱，选中小节后可以点「怎么练」或「提醒草稿」。两个按钮都只生成草稿，发送前可以改内容和时间。关闭曲谱后，仍可在原对话继续处理其他任务。

侧栏直接搜本机会话标题、正文和曲谱。要找新视频，点「在 YouTube 找视频…」检查草稿后发送。普通网页资料可以在对话里直接问。搜索路径和数据范围见[桌面说明](docs/desktop.md)。

## 扒谱

- **找视频**：说歌名、人名和版本就行，例如「John Mayer 那首的 jam 版」。它会换三种问法搜 YouTube，把伴奏、纯音频、讲音色的排到后面（[`music/search.ts`](src/music/search.ts)）。
- **谱面**：点小节跳到那里播放；点小节号选中并循环，按住 Shift 选一段。选中后提问，助手知道你说的是哪几小节。
- **改谱**：点一个音，数字改品位，↑↓ 换弦，退格删除，⌘Z 撤销；也可以直接让助手改。橙色的音是模型没把握的。
- **怎么做的**：本地先算起音时刻、拍子和每段的音高分布，模型只引用起音的编号，不报时间；它报每个画面里食指在几品，用哪根弦由本地按手位算。
- **准确率**：只有一首有对照谱，61 秒的指弹《Amazing Grace》：画面带谱时找到 96%、写对 95%；裁掉谱时 94% 和 78%。人声、扫弦、失真、乐队都没测过。
- **限制**：最长 12 分钟，只支持六弦吉他，不标时值、推弦、滑音。视频的声音和截图会发给 OpenAI，只处理你有权使用的视频。歌存在 `~/Library/Application Support/Komo/songs`。

## 开发与排查

- [桌面交互和搜索](docs/desktop.md) 包含选曲、练习提醒、搜索路径、性能验证和故障排查。
- [架构说明](docs/architecture.md) 包含目录分层、引擎契约、工具和关键取舍。

## 权限

下表适用于 Pi 和 Komo 自己的工具：

| 档位 | 只读 | 改工作目录内的文件 | 写目录外、跑 bash、未声明安全的 MCP 工具 |
|---|---|---|---|
| `ask` | 直接做 | 先问 | 先问 |
| `auto`（默认） | 直接做 | 直接做 | 先问 |
| `full` | 直接做 | 直接做 | 直接做 |

Pi 的 bash 始终在 macOS `sandbox-exec` 里运行：不能联网，只能写工作目录和临时目录，读不到 `~/.ssh` 等凭据目录；其他系统不提供 bash。Codex 和 Claude Code 用自己的文件和命令工具，它们提出的写文件、跑命令请求在任何档位都会问你。

## 配置与数据

| 变量 | 作用 |
|---|---|
| `LLM_BASE_URL` `LLM_API_KEY` `LLM_MODEL` | Pi 的默认接口；也可以在桌面设置里填 |
| `KOMO_ENGINE` | 默认引擎：`pi` / `codex` / `claude` |
| `KOMO_SEARCH_PROVIDER` | Pi 的网页搜索。设为 `exa-mcp` 会把搜索词发给 [Exa MCP](https://exa.ai/docs/get-started/exa-mcp)，免密钥，有频率限制 |
| `TAVILY_API_KEY` `BRAVE_API_KEY` `EXA_API_KEY` | 也可以填搜索服务的密钥，默认按表中顺序选第一个已配置的服务，可用 `KOMO_SEARCH_PROVIDER=tavily`、`brave` 或 `exa` 指定优先项 |
| `KOMO_DATA_DIR` | 数据目录，默认 `data/` |
| `KOMO_MCP_CONFIG` | MCP 配置文件，例子见 [`mcp.feishu.example.json`](mcp.feishu.example.json) |
| `LANGFUSE_*` | 追踪；不填就不上报 |

修改项目根目录的 `.env` 后重启 Komo。未配置搜索时，Pi 内置的 `web_fetch` 只能读已知网址。Codex 和 Claude Code 的原生搜索由各自引擎提供。

会话、记忆和队列都在 `KOMO_DATA_DIR`，不进 Git。桌面端填的 key 明文存在本机的设置文件里，仅当前系统用户可读。开启 Langfuse 后，对话和工具结果会写进追踪。

## 现状

- 已有：行为测试覆盖崩溃恢复、审批、插话、委派上限、记忆和多账号。
- 还没有：效果评测（记忆准确率、学到的技能有没有用、压缩后的成功率、提示词注入）、安装包、自动更新。

更多：[开发记录](docs/history.md) · [OpenMausBot 拆解](docs/openmausbot-notes.md) · [早期设计](docs/design-draft.md)
