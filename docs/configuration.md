# 配置、权限与数据

[返回首页](../README.md) · [桌面使用](desktop.md)

## 权限

下表适用于 Pi 和 Komo 自己的工具。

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
| `KOMO_ENGINE` | 新对话的默认引擎：`codex` / `pi` / `claude`。不写时用 Codex，没装 Codex 才用 Pi。装了 Codex 时实际运行项目自带的那份（`node_modules/@openai/codex`），模型列表才是新的；要换成别的程序，设 `KOMO_CODEX_BIN` |
| `KOMO_SEARCH_PROVIDER` | Pi 的网页搜索。设为 `exa-mcp` 会把搜索词发给 [Exa MCP](https://exa.ai/docs/get-started/exa-mcp)，免密钥，有频率限制 |
| `TAVILY_API_KEY` `BRAVE_API_KEY` `EXA_API_KEY` | 也可以填搜索服务的密钥，默认按表中顺序选第一个已配置的服务，可用 `KOMO_SEARCH_PROVIDER=tavily`、`brave` 或 `exa` 指定优先项 |
| `KOMO_DATA_DIR` | 数据目录，默认 `data/` |
| `KOMO_MCP_CONFIG` | MCP 配置文件，例子见 [`mcp.feishu.example.json`](../mcp.feishu.example.json) |
| `LANGFUSE_*` | 追踪；不填就不上报 |

修改项目根目录的 `.env` 后重启 Komo。未配置搜索时，Pi 内置的 `web_fetch` 只能读已知网址。Codex 和 Claude Code 的原生搜索由各自引擎提供。

会话、记忆和队列都在 `KOMO_DATA_DIR`，不进 Git。桌面端填的 key 明文存在本机的设置文件里，仅当前系统用户可读。开启 Langfuse 后，对话和工具结果会写进追踪。

## macOS 桌面数据

桌面设置和视频库使用 Electron 的用户目录，默认在 `~/Library/Application Support/Komo/`。每个视频的文件和练习记录分别在 `songs/<id>/video.mp4` 和 `songs/<id>/song.json`。文档引用、标签状态和阅读进度保存在本机界面存储中。截图及谱面图片发送时写入 `KOMO_DATA_DIR` 下的 `workspaces/attachments/<会话编号>/`。

备份时同时保留运行时数据目录和桌面用户目录。不要将设置文件、会话附件或含有密钥的配置提交到仓库。

## Hindsight（桌面默认开启）

开发环境使用 uv 和 Python 3.12。运行 `npm run hindsight:install`，桌面端默认启动，左下角「记忆」可停用或刷新最近 100 条事实。首次启动需下载 BAAI/bge-m3（约 2.3 GB）。旧库升级前需备份并用 hindsight-admin reembed 迁移到 1024 维，重启后执行 reembed --finish。Komo 记住开关，下次启动会加载官方 API 和内嵌 PostgreSQL 实例 `pg0://komo`。服务只监听 127.0.0.1:8888，默认没有访问认证，仅适合可信的单用户电脑。停用会停止托管进程，保留数据库。清空会话不会删除已提取的长期记忆。

默认从项目 .env 读取 LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL 或 LLM_MODEL，使用 OpenAI 兼容接口。托管服务可以使用 Codex 登录账号，无需另配 API Key，或使用默认 Pi 的 API。详见[记忆工作流](memory-workflow.md)。在设置 → AI 中手动保存默认 Pi 后优先使用该配置，可恢复使用 .env。使用云模型时会把文本交给该提供商处理。服务启动失败时，可关闭开关，运行 `npm run hindsight` 查看日志。自行常驻服务时设 KOMO_HINDSIGHT=1 并重启桌面端，改用外部进程，默认库名 komo 可用 KOMO_HINDSIGHT_BANK 覆盖。

多轮检索先改写问题（最多 10 秒），失败用原问。随后 Recall 限时 850 毫秒。记忆服务未启动或检索退避期间，工具列表隐藏 memory。查询改写可以接收近期问答。成功的直接对话把用户原话交给 Hindsight，由它决定记什么；上一条回答的开头随同提交，只用于理解指代。当前回答、附件正文和工具输出不写入 Hindsight。使用云模型时，提取和改写都会发送对话片段并消耗额度。请勿输入凭据。

Hindsight Sessions 默认每 4 次提交或空闲 60 秒启动异步抽取（HINDSIGHT_API_SESSION_SAVE_EVERY_TURNS、HINDSIGHT_API_SESSION_IDLE_MS）。提交成功只表示收到消息。删除聊天不会删除 Hindsight 的副本。

库名按 KOMO_HINDSIGHT_BANK、数据目录中的 memory-bank.txt、komo 的顺序确定，重启后生效。默认库的队列为 pending-memories.json，其他库使用带库名的独立队列，最多保留 500 条。写入失败会保留待处理消息，重连或下次对话结束后重试。切换库保留原有数据。Pi、Codex 和 Claude Code 使用同一记忆库。

Pi 每次模型生成默认限时 120 秒（Claude 300 秒，网关会攒着长参数不发），包含首个事件超时后的重试，工具执行时间单独计算。可用 KOMO_GENERATION_TIMEOUT_MS 设置毫秒数。超时后不执行尚未生成完成的工具请求。

在设置 → 个人资料与记忆里点「忘掉」，或直接让 Komo 忘掉某件事，会停用对应事实和由它得出的归纳，之后不再召回。停用的事实在 Hindsight 数据库里仍有存档。不再读写 Markdown 长期记忆。默认 Pi 的接口编辑页支持粘贴 .env 配置，保存到桌面设置，不覆盖项目文件。
