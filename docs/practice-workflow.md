# 和弦谱：伴奏和吉他谱

打开 iReal Pro 曲目、带和弦的 MusicXML，或让 Komo 把 PDF、照片做成和弦谱后，同一份资料有两个视图：「和弦谱」和「吉他谱」。底部播放条对两个视图都有效。

## 用代码生成和弦谱与六线谱

下面的例子把一份练习记录中的低音延长四拍，让两根高音弦一起发声，在第 2.5 拍换和弦，随后留一小节休止。将这段代码放在项目根目录的 Node ES 模块中就能生成 MusicXML，桌面 Agent 用同一份 source 调用 chart_create 时，Komo 会先用实际的吉他谱解析器逐音回读，再保存并打开文件。

```js
import { chartXml, chartSource } from "./electron/renderer/chart-make.js";

const source = {
  title: "双视图练习", key: "F", bpm: 92,
  sections: [{ name: "A", bars: ["1:F 2.5:C", "-"] }],
  tab: [
    { bar: 1, beat: 1, string: 6, fret: 1, length: 4 },
    { bar: 1, beat: 1, string: 2, fret: 1, length: 1 },
    { bar: 1, beat: 1, string: 1, fret: 1, length: 1 },
    { bar: 1, beat: 2.5, string: 1, fret: 0, length: 0.5 }
  ]
};
const xml = chartXml(source);
const input = chartSource(new TextEncoder().encode(xml));
console.log(input.tab.length); // 4
```

按书面小节从 1 编号，beat 从 1 起算，length 使用同一拍长，6/8 的一拍为附点四分音符。传入 tab 时没有音符的位置按休止处理，省略 tab 时仍根据和弦生成按法。标准六弦吉他的一弦为高 E，每个音的品位限制在 0 至 22，同弦重叠或跨小节的音会在保存前报错。整份谱最多 400 小节、4096 个音。

桌面端可用 score_read 的 overview 查看 render.chartBars 和当前视图，吉他视图还会返回已绘制的 SVG 行数与音符数。谱面较长时视口只绘制部分音符，核对完整范围时用 full 读取指定小节。上例应返回两个小节，第一小节有四个音，第二小节的 notes 为空。续写时 append 使用整份谱的绝对小节号，修正和弦用 fix，原 TAB 随谱面保留。

## PDF 做成和弦谱

PDF 上点「做成伴奏」，或直接说要伴奏。模型按 `score` 技能直接看随消息附带的页图（一次最多四页），用 `chart_create` 交来，[chart-make.js](../electron/renderer/chart-make.js) 校对、换算并存成 MusicXML，放进曲谱并打开。之后和 iReal 曲目一样能播、能移调。

**读得准不准看模型**。两页的《你要的爱》一次发给模型，数 72 小节并抄和弦（2026-12-29，每个模型两次）：claude-opus-5-6 全对；gpt-6.3-astra、gemini-4-argon 和弦名全对，有 3–4 处拍位错；gpt-5.4-mini 数成 86 和 77 小节，和弦错 30 处以上。所以这里不切图、不投票，用能看准的模型直接读。

级数由代码按调换算，不由模型算。例如 F 调 `["1","1:3 2.5:6m","5m7 17"]` → `F`、第 1 拍 `A` 第 2.5 拍 `Dm`、`Cm7` 接 `F7`。没写 m 就是大三和弦，不按顺阶改成 `Am`。`-` 是没印和弦，延续上一个；`%` 同上一小节；反复写 `|:` `:|`，跳房子写 `[1` `[2`，另有 `segno`、`coda`、`D.S.alCoda`。任何一小节看不懂就整份报错，不落盘。

文件在 `data/workspaces/attachments/<会话>/<曲名>.musicxml`，里面带着原始输入。`chart_create({fix:[{bar:46,chords:"4m6"}]})` 只改那一小节，`append` 接下一批页，都写回同一份，速度设置和改过的按法保留。同名文件不是 Komo 做的就另起名字。

iReal Pro 面板可以把打开的这份谱发过去：整拍以外的换和弦挪到下一拍，超过 48 小节时把和弦少的小节排紧，仍超过 192 格则要先选一段。

## 谱面和播放顺序

[chord-sheet.js](../electron/renderer/chord-sheet.js) 把谱解析成小节。iReal 一行 16 格，和弦占一格，空格是空格子，逗号只作分隔，所以格子的位置就是拍子的位置。例如 `C#-7 sW/G#,W/G,|` 在 4/4 里是第 1 拍 C#m7、第 3 拍 C#m7/G#、第 4 拍 C#m7/G。[chart-view.js](../electron/renderer/chart-view.js) 照原谱排版。

`route()` 展开反复、跳房子、`3x`、D.C./D.S.、Coda 和 Fine。例如 `{C |N1 F }|N2 G |C Z` 播放 1 2 1 3 4。整首循环时前奏只弹一遍。没有写 D.C./D.S. 的 Coda 在循环里不进。选了几小节时按书写顺序循环这几小节，不展开反复。小节编号始终是书写小节。

## 伴奏

[band.js](../electron/renderer/band.js) 按风格写出鼓、贝斯和和弦的音符，只算不发声，同一首歌同一遍结果固定。[synth.js](../electron/renderer/synth.js) 用 alphaTab 依赖自带的 SONiVOX 音色库（Apache 2.0）发声，不联网。风格先按谱上写的猜，可在播放条改。速度依次取 iReal 里存的速度、谱上写的 bpm、该风格的默认值。认不出的和弦只打拍子，不猜。

## 吉他谱

默认自动选和弦按法：低音在最低的弦、四品之内、离上一个把位最近。可以由对话改写，也能手改，写了就跟伴奏一起响。每份谱的调、风格、速度、静音和写好的谱存在本机 `komo.chart.v1.<资料>`，同一份谱在各个对话里共用，不改 iReal 曲库。移调时写好的谱整条平移，按不到就高八度。播放条的「和弦」同时管伴奏和弦与吉他谱里的和弦。

指板由 [fretboard.js](../electron/renderer/fretboard.js) 绘制，两种谱共用。默认显示当前大调或自然小调，R 是主音。左上角可以换音阶：和声与旋律小调、五声、布鲁斯、各调式、变化音阶、减音阶和全音阶，共 19 种；主音可以用调的主音，也可以跟随当前和弦。跟随和弦且音阶选「自动」时按和弦性质选，例如 Dm7 用多利亚、G7 用混合利底亚。选择会保存，两种谱共用。开启「和弦音」后，音程改为相对当前和弦，R 是和弦根音。和弦音亮起，其余音阶音变淡。例如 C 大调遇到 A7，C♯ 亮起标 3，C 仍留在背景。没有可识别的调性时只显示可识别的和弦音。外圈标记当前按法或视频中正在响的音。默认 18 品，视频中按调弦、变调夹和最高品位调整。

指板上方是现在和后面两三个和弦，由 [chord-strip.js](../electron/renderer/chord-strip.js) 画，也是两边共用。播放时按真正的播放顺序取，例如循环第 5–8 小节，到第 8 小节时后面写的是第 5 小节的和弦。 和弦谱切到吉他谱后，暂停时点击上方的和弦即可试听该和弦的第一组按法，不改动选区。

**手改**。点六线谱上的空处或音放光标，再输入品位，或在指板上点一格。方向键移动光标（Shift 走十六分），⌥←→ 挪音，− + 改品位，⌫ 删除，⌘Z 撤销。点另一根弦是加一个音。手改过的小节带 `hand` 标记，`score_read` 以 `editedByUser` 告诉模型。

选中一个音后，旁边的小面板可以改时值、附点和技巧：推弦（B，依次全音、半音、一个半、两个全音）、放回（R）、揉弦（V）、击勾弦（H）、滑音（S）、闷音（X）、手掌闷音。

**节奏和技巧**。[rhythm.js](../electron/renderer/rhythm.js) 从起点和 `length` 算符干、符杠、附点、连音线、三连音和休止符，[tab.js](../electron/renderer/tab.js) 画。例如第 1 拍 `length:1.5`、第 2.5 拍 `length:0.5` 画成附点四分加八分。技巧写在音上：`{beat:1,string:2,fret:8,length:2,bend:2,tech:["vibrato"]}` 是推一个全音再揉弦，度数按推到的音算。声音也照着弹：推弦和滑音改音高，击勾弦的落点不重新拨弦。视频扒谱没有记录松手时间，按起音间隔估算时值。跟弹和整页谱共用同一套[演奏技巧记号](desktop.md#核对演奏技巧)。

**级数**。只写第几级和大小减增，例如 E 大调里 E6 是 I、C♯m7 是 VIm、A/B 是 IV/V；六、七、九音看和弦名。

**音色**。[tones.js](../electron/renderer/tones.js) 有 11 种吉他音色，全部本机计算，现在只有手改时试听用到其中的清音。电吉他音色用逐音录音 [emily.bin](../electron/sounds/README.txt)（Karoryfer Emilyguitar，CC0，8 MB，随仓库分发），读不到时用单档录音 guitar.sf2（FreePats FSBS，CC0）；木吉他、尼龙弦和闷音由 [pluck.js](../electron/renderer/pluck.js) 按弦长、拨弦位置和拾音器位置算出。

## 对话工具

工具请求由 [desk.ts](../src/music/desk.ts) 发到当前会话打开的资料，12 秒超时。其他会话的请求会被界面拒绝。

| 工具 | 作用 | 例子 |
| --- | --- | --- |
| `ireal_search` | 在本机曲库找谱，等用户选 | `{query:"lovely"}` |
| `score_read` | 读小节和当前按法 | `{from:5,to:8}` → `5: 1:C#m7`，按法 `1:x46454` |
| `chart_create` | 把读到的和弦做成谱，或改几小节、接着加页 | `{title:"…",key:"F",bpm:74,sections:[{name:"主歌",bars:["1","3"]}]}` |
| `practice_open` | 设置循环、速度、风格和调，不会自动播放 | `{from:5,to:8,bpm:88,key:"G"}` |
| `chart_write` | 写和弦按法和节奏，可撤销 | `{bars:[{bar:5,grips:[{beat:1,frets:"x46454"}]}]}` |

按法里夹的单音写成 `拍:弦/品(时值,技巧)`。`chart_write` 先校对整批再落笔。拍子超出小节、同一根弦两个音、同一拍跨度超过 5 品都会报错，谱面不变。写完返回每个音是和弦的几度，例如 C#m7 上的 E 是 ♭3，模型据此自查。

`score_read({page:2})` 只读文字层。当前 PDF 可以通过 `document_read` 搜索或查看其他页和局部高清图。PDF 要先做成和弦谱才有伴奏。

## 对比编配版本

在 iReal 或 MusicXML 和弦谱中点一个小节或拖选一段，选区会随下一条对话发送。例如选第 5–8 小节，输入「少换把，保留节奏」。[编配 Skill](../skills/arrange/SKILL.md) 指导助手在副本里调整按法，程序检查版本、拍位、弦品及手改保护。试听时留意第 4 小节进入和第 9 小节接出的手位。

有多个版本时，播放条显示版本名。点击 ⇄ 对比原版和最近选择的副本，点击 ☆ 将当前版本设为默认。谱面标出改动的小节，悬停版本名可查看摘要。切换时已排入音频队列的小节照旧播放。版本保存在本机，原文件不变。

运行 `node_modules/.bin/electron --user-data-dir="$(mktemp -d /private/tmp/komo-test-XXXXXXXX)" test/desktop-arrangement.mjs` 可以在独立窗口中验证版本操作。

## 待办：写 solo

2026-12-30 停用。写出来的 solo 音都对、检查也通过，听起来仍然不像人弹的。界面入口、`write-solo` 技能和 `chart_write` 的 solo 层都已去掉，代码在提交 `30c3773`。以前写的 solo 还存在本机 `komo.chart.v1.<资料>` 的 `solo` 里，没有删。

重新做之前，按这个顺序来：

1. **先分清是音的问题还是声音的问题**。取一段真人演奏的四小节，用原声和 Komo 的音色各放一遍。用 Komo 放也难听，先修音色和时值；好听，才是写法的问题。
2. **改编真实乐句，不从零生成**。来源可以是自己扒过的谱，或公开数据集（Weimar Jazz Database 有 456 段爵士 solo；Guitar-TECHS 有电吉他演奏）。用之前核对许可。
3. **一次给四小节、三个候选，用耳朵挑**。选中的留下，再往后接。
