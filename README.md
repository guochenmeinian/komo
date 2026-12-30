# Komo

Komo 是陪你练吉他的个人 Agent。

- **视频扒谱** · 粘贴 YouTube 链接或导入本地视频，生成六线谱（TAB）和和弦，跟着原声降速、分段循环练习。
- **和弦伴奏** · 导入 iReal Pro 曲目或 MusicXML，像在 iReal Pro 里一样播放和弦进行。可移调、调速，切换伴奏风格和对应音色。
- **对话改谱** · 选中XML或者特定小节，让 Agent 调整和弦进行、指法或伴奏节奏，切换版本对比试听。
- **看谱练习** · 打开 PDF 或谱面图片，框选片段提问，记录练习笔记。
- **吉他调音器** · 支持标准调弦、Drop D、降半音和降全音。
- **插件** · 连接Notion、Google等MCP；长期记忆；后台任务。

## 启动

需要 Node.js 22.19 或更高版本，桌面端主要在 macOS 上验证。

```sh
npm ci
npm run desktop
```

[使用指南](docs/desktop.md) · [模型与工具配置](docs/configuration.md)
