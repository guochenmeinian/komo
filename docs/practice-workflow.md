# 和弦谱：伴奏、吉他谱和写谱

打开 iReal Pro 曲目、带和弦的 MusicXML，或让 Komo 把 PDF、照片做成和弦谱后，同一份资料有两个视图：「和弦谱」和「吉他谱」。底部播放条对两个视图都有效。

## PDF 做成和弦谱

PDF 上点「做成伴奏」，或直接说要伴奏。模型按 `score-to-chart` 技能先调用 `score_chords` 读和弦，再用 `chart_create` 交来，[chart-make.js](../electron/renderer/chart-make.js) 校对、换算并存成 MusicXML，放进资料库并打开。之后和 iReal 曲目一样能播、能移调、能写 solo。

**怎么读准**。整页给小模型看基本读不对：《你要的爱》72 小节用 gpt-5.4-mini 错了 71 个，把旋律数字当和弦、数错小节。所以 [score-lines.js](../electron/renderer/score-lines.js) 先按空白切成一行一行，找出小节线，给每个小节涂底色、标号，[read-chords.ts](../src/music/read-chords.ts) 再逐行放大问“几号小节上面写了什么”。每行问两遍，不一致问第三遍，还定不下来放进 `unsure`，例如 `{bar:14,page:1,line:4,seen:["1:3 2.5:6m","1:3 3:6m"]}`，由模型对照原图或告诉用户。读到的小节留在程序里，模型做谱时只报 `{name:"主歌",from:1,to:8}`，漏了或重了都报错：让它自己抄 72 小节，它抄成了 91。第一次做谱时 `fix` 也只对 `unsure` 里的小节有效。小节线是一根光杆：数字 1 有底座、和弦方框连着横边，都不算。五线谱上符干也像光杆，切得不准。这一步用会话里 Pi 的模型，没有就用后台模型。

级数由代码按调换算，不由模型算。例如 F 调 `["1","1:3 2.5:6m","5m7 17"]` → `F`、第 1 拍 `A` 第 2.5 拍 `Dm`、`Cm7` 接 `F7`。没写 m 就是大三和弦，不按顺阶改成 `Am`。`-` 是没印和弦，延续上一个；`%` 同上一小节；反复写 `|:` `:|`，跳房子写 `[1` `[2`，另有 `segno`、`coda`、`D.S.alCoda`。任何一小节看不懂就整份报错，不落盘。

文件在 `data/workspaces/attachments/<会话>/<曲名>.musicxml`，里面带着原始输入。`chart_create({fix:[{bar:46,chords:"4m6"}]})` 只改那一小节，`append` 接下一批页，都写回同一份，速度设置和 solo 保留。同名文件不是 Komo 做的就另起名字。

iReal Pro 面板可以把打开的这份谱发过去：整拍以外的换和弦挪到下一拍，超过 48 小节时把和弦少的小节排紧，仍超过 192 格则要先选一段。

## 谱面和播放顺序

[chord-sheet.js](../electron/renderer/chord-sheet.js) 把谱解析成小节。iReal 一行 16 格，和弦占一格，空格是空格子，逗号只作分隔，所以格子的位置就是拍子的位置。例如 `C#-7 sW/G#,W/G,|` 在 4/4 里是第 1 拍 C#m7、第 3 拍 C#m7/G#、第 4 拍 C#m7/G。[chart-view.js](../electron/renderer/chart-view.js) 照原谱排版。

`route()` 展开反复、跳房子、`3x`、D.C./D.S.、Coda 和 Fine。例如 `{C |N1 F }|N2 G |C Z` 播放 1 2 1 3 4。整首循环时前奏只弹一遍。没有写 D.C./D.S. 的 Coda 在循环里不进。选了几小节时按书写顺序循环这几小节，不展开反复。小节编号始终是书写小节。

## 伴奏

[band.js](../electron/renderer/band.js) 按风格写出鼓、贝斯和和弦的音符，只算不发声，同一首歌同一遍结果固定。[synth.js](../electron/renderer/synth.js) 用 alphaTab 依赖自带的 SONiVOX 音色库（Apache 2.0）发声，不联网。风格先按谱上写的猜，可在播放条改。速度依次取 iReal 里存的速度、谱上写的 bpm、该风格的默认值。认不出的和弦只打拍子，不猜。

## 吉他谱

两层：「和弦」默认自动选按法（低音在最低的弦、四品之内、离上一个把位最近），「Solo」默认为空。两层都能由对话改写，也能手改，写了就跟伴奏一起响。每份谱的调、风格、速度、静音和写好的谱存在本机 `komo.chart.v1.<资料>`，同一份谱在各个对话里共用，不改 iReal 曲库。移调时写好的谱整条平移，按不到就高八度。播放条的「和弦」同时管伴奏和弦与吉他谱里的和弦，写了 solo 才多出「Solo」开关。

指板由 [fretboard.js](../electron/renderer/fretboard.js) 画，0–18 品上标出当前和弦的全部和弦音，写音程不写品位，根音 R 单独一个颜色。例如 F♯7 是 R、3、5、♭7，A 弦 4 品的 C♯ 标 5。和弦层一直圈着当前按法，换按法才变；solo 层圈正在响的音，不属于和弦的临时显示成空心。换和弦时原地改字，不重画。

**手改**。点六线谱上的空处或音放光标，再输入品位，或在指板上点一格。方向键移动光标（Shift 走十六分），⌥←→ 挪音，− + 改品位，⌫ 删除，⌘Z 撤销。solo 层点另一根弦是把音挪过去，和弦层是加一个音。手改过的小节带 `hand` 标记，`score_read` 以 `editedByUser` 告诉模型。

选中一个音后，旁边的小面板可以改时值、附点和技巧：推弦（B，依次全音、半音、一个半、两个全音）、放回（R）、揉弦（V）、击勾弦（H）、滑音（S）、闷音（X）、手掌闷音。

**节奏和技巧**。[rhythm.js](../electron/renderer/rhythm.js) 从起点和 `length` 算符干、符杠、附点、连音线、三连音和休止符，[tab.js](../electron/renderer/tab.js) 画。例如第 1 拍 `length:1.5`、第 2.5 拍 `length:0.5` 画成附点四分加八分。技巧写在音上：`{beat:1,string:2,fret:8,length:2,bend:2,tech:["vibrato"]}` 是推一个全音再揉弦，度数按推到的音算。声音也照着弹：推弦和滑音改音高，击勾弦的落点不重新拨弦。视频扒的谱没有时值，仍是紧凑版式。

**音色**。[tones.js](../electron/renderer/tones.js) 有 11 种 solo 音色，采样经过失真、箱体、合唱和延迟，全部本机计算。写了 solo 后在播放条选，对话用 `practice_open({tone:"fusion"})` 设。

**写 solo**。[solo-brief.js](../electron/renderer/solo-brief.js) 只选风格和难度。范围来自六线谱上划线选中的小节，或直接用文字说。两样都没有时，`write-solo` 技能要求先问一句再写，`score_read` 返回的 `sections` 供它列选项。点「写」直接发给 Komo，输入框里的草稿保留。「按我的口味」让模型先用 `memory(action=search)` 查音乐偏好。

## 对话工具

工具请求由 [desk.ts](../src/music/desk.ts) 发到当前会话打开的资料，12 秒超时。其他会话的请求会被界面拒绝。

| 工具 | 作用 | 例子 |
| --- | --- | --- |
| `ireal_search` | 在本机曲库找谱，等用户选 | `{query:"lovely"}` |
| `score_read` | 读小节、当前按法和已写的 solo | `{from:5,to:8}` → `5: 1:C#m7`，按法 `1:x46454` |
| `score_chords` | 逐行读打开的 PDF 上的和弦，一次最多 6 页 | `{pages:[1,2]}` → `{totalBars:72,head:{key:"F",bpm:74},lines:[…],unsure:[…]}` |
| `chart_create` | 把读到的和弦做成谱，或改几小节、接着加页 | `{title:"…",key:"F",bpm:74,sections:[{name:"主歌",bars:["1","3"]}]}` |
| `practice_open` | 设置循环、速度、风格、调和 solo 音色，不会自动播放 | `{from:5,to:8,bpm:88,key:"G"}` |
| `chart_write` | 写 solo 或和弦按法，可撤销 | `{layer:"solo",bars:[{bar:5,notes:[{beat:1,string:2,fret:5}]}]}` |

`chart_write` 先校对整批再落笔。拍子超出小节、同一根弦两个音、同一拍跨度超过 5 品都会报错，谱面不变。写完返回每个音是和弦的几度，例如 C#m7 上的 E 是 ♭3，模型据此自查。

PDF 只随消息传入图片，`score_read({page:2})` 只读文字层。PDF 要先做成和弦谱才有伴奏。
