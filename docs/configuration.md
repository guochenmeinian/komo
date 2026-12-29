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
| `KOMO_ENGINE` | 默认引擎：`pi` / `codex` / `claude` |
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

## Hindsight（桌面，可选）

开发环境使用 uv 和 Python 3.12。运行 `npm run hindsight:install`，在左下角「记忆」启用。首次启动需下载 BAAI/bge-small-zh-v1.5。Komo 记住开关，下次启动会加载官方 API 和内嵌 PostgreSQL 实例 `pg0://komo`。服务只监听 127.0.0.1:8888，默认没有访问认证，仅适合可信的单用户电脑。停用会停止托管进程，保留数据库。清空会话不会删除已提取的长期记忆。

默认从项目 .env 读取 LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL 或 LLM_MODEL，使用 OpenAI 兼容接口。可用 HINDSIGHT_API_LLM_PROVIDER、HINDSIGHT_API_LLM_BASE_URL、HINDSIGHT_API_LLM_API_KEY 和 HINDSIGHT_API_LLM_MODEL 单独指定。此配置独立于桌面模型选择器。使用云模型时会把文本交给该提供商处理。服务启动失败时，可关闭开关，运行 `npm run hindsight` 查看日志。自行常驻服务时设 KOMO_HINDSIGHT=1 并重启桌面端，改用外部进程，默认库名 komo 可用 KOMO_HINDSIGHT_BANK 覆盖。

普通消息会并行查询记忆，850 毫秒后回退到本地检索。成功回合异步提交用户原话，不回填旧会话，不提交助手回复、附件、结构化选区、笔记引用和自动任务。常见凭据与链接过滤不能保证识别所有敏感数据。受理只表示已提交，不保证提取成功。原有本地记忆、历史检索和自动整理仍独立运行。
