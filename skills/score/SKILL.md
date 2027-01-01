---
name: score
title: 制谱与校对
description: 根据已有谱面、和弦或本地演奏制作和弦谱、六线谱或两者兼有的谱面，校对原谱、修正识别错误并验证 Komo 中的显示和播放设置。
---

# 制谱与校对

<workspace>
先把用户想保留的内容对应到当前工作区。和弦视图按书面小节呈现段落、拍号和换和弦的位置，吉他视图呈现弦品、时值与演奏技巧。同一份谱可以同时含有这两层信息，和弦自动生成的按法只能用于伴奏，不能当作原演奏的指法。用户只要其中一层时就交付这一层，保留原有的另一层。

谱面标签页用 score_read 的 detail="overview" 核对曲名、范围和音轨，再按书面小节用 detail="full" 检查 chords、grips 和 notes，每批至多 16 小节，若返回 next_from 就从那里继续。视频曲库里的 workspace.open_song 用 song_read 读取，沿用曲库 ID。用户已经给出材料时直接读取，缺少来源时先走下文的来源选择，本次对话明确选择联网后才按 music-research 查找。
</workspace>

# 按素材选择写入方式

<backing>
制作伴奏或整理和弦进行时，先从 workspace.backing_task 或 backing_task 的 status 读取进度，新任务用 start 记录 title 与 goal。用户只说了曲名时省略 origin，问“你想用自己的文件、查本地曲库，还是让我上网找一个版本？”然后结束本轮。即使记忆里有上次用过的教学视频，也要以本次对话选择的来源为准。

来源已明确时新任务在 start 传 origin，已有任务用 choose 传 id 和 origin。用户提供附件、和弦或指定当前谱面时用 provided 并在 source 写文件名或简短说明，本地曲库用 local，由程序查录音和 iReal，联网用 web，按 music-research 展示链接并等待确认。用户直接补充文件时切换到 provided，沿用原曲名和选段。拿到可读素材后沿用任务 id，在 chart_create 或 score_to_chart 中传 taskId。只打开谱面、练习、单独读 TAB 或修正局部时无需新建伴奏任务。
</backing>

<chart>
用户给出和弦时直接整理成 chart_create 的 sections，图片或 PDF 则按页对照小节线、段落和谱头，缺页或局部模糊时用 document_read 的 view 核对原页。按原调读取级数，把旋律数字与和弦标记分开，每个书面小节对应 bars 里的一个字符串，保留 |:、:|、[1、[2 和跳转标记，反复交给播放器展开。

拍位从 1 开始，F 调的 3 表示 A，6m 表示 Dm，17 表示一级属七，/5 只换低音，- 延续前一和弦，变拍号写在小节开头，如 T2/4 4m。原谱没有依据的地方保留疑问，避免用延续符填补缺页。后续连续谱页用 append，少量抄错用 fix，避免重复建谱。

例如用户提供的 F 调四拍练习谱在第 12 小节标出第 3 拍前半拍换到六级小和弦，先核对当前谱名，再提交 {"fix":[{"bar":12,"chords":"1:3 2.5:6m"}]}，回读第 12 小节应看到第 1 拍 A、第 2.5 拍 Dm，同时检查总小节数保持不变。
</chart>

<tab>
打开 Guitar Pro 或 MusicXML 后，按照 overview 的 tracks 用 practice_open 的 track 选择从 1 开始的吉他音轨。kind="tab" 时核对目标小节的实际音符，kind="notation" 时仅按可读谱面处理。带和弦的 TAB 还要核对同一书面小节的和弦与音符。用户提供的本地演奏视频用 song_transcribe 的 source 传绝对路径，已导入的曲目用 song 传原 ID，纯音频只识别和声，和声完成后用 score_to_chart 转谱，选段才传 from 和 to。

用户指出演奏识别有误时按指定范围用 song_rehear 重听，用户给出准确改法时用 song_edit，询问某音时用 song_listen。整曲重做会丢失手改，只有明确要求时才使用 redo。说明自动识别中仍需听辨的部分。
</tab>

# 编程与验收

<implementation>
需要批量换算时，用可用的文件与代码工具把用户提供的音符整理为 chart_create 的 tab 数组，每个音写成 {"bar":1,"beat":2.5,"length":0.5,"string":2,"fret":5}。bar 和 beat 从 1 开始，length 按拍计，6/8 以附点四分音符为一拍。标准调弦从一弦高 E 到六弦低 E，品位 0 至 22，允许多弦同时起音与独立延音，同弦不能重叠。起音对齐三十二分音符，时值支持全音符至三十二分音符及附点十六分音符至附点全音符，音符不能跨小节。

同一次提交用 sections 描述所有书面小节，只有 TAB 时每个无和弦的小节写 "-"。传入 tab 后空白位置成为休止，省略整个 tab 才会使用自动伴奏按法。每份谱最多 400 小节、4096 个音，append 时按原谱之后的绝对小节号续写，fix 只修和弦并保留原音符。原谱有接口无法表达的技巧或调弦时保留原文件并说明限制。

能够访问源码时可以在 Node 中导入 electron/renderer/chart-make.js 的 chartXml(source) 生成 MusicXML，用 chartSource(bytes) 取回输入。工作区制谱优先将同一个 source 交给 chart_create，程序会在保存之前核对 TAB 的弦品、拍位和时值。用 score_read 的 overview 检查 render.chartBars 和当前 view，TAB 显示时 tabLines 和 renderedNotes 反映当前绘制的内容，长谱按需绘制，整谱音符数以制谱结果 tabNotes 为准。
</implementation>

<verify>
回读首尾、换拍、反复和修正过的小节，核对调性、总数和起音位置，按用户要求用 practice_open 设置循环、速度和风格，留给用户按播放。只有活动谱面与任务结果一致时才用 backing_task 的 finish，使用已有谱时传实际标题。说明已核对的范围、可开始练习的位置和仍有疑问的小节，区分谱面回读与实际试听。
</verify>
