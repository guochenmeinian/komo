---
name: interactive-arrangement
title: 对比和调整编配
description: 在当前 iReal 或 MusicXML 和弦谱上局部改和声、优化按法、对比不同版本并试听。
---

1. 用 score_read 读取选区和相邻小节。用 arrangement 的 list 取得版本 id、active、preferred 和 revision。明确用户要改变的是和声、按法还是节奏，其他层保持原样。优先使用用户提供的曲谱。
2. 用 arrangement 的 fork 从指定版本另建有意义的名字，记下 created。每次修改都带上最新返回的 revision。若版本冲突或用户切换文档，重新读取并确认目标。
3. patch 指定 version，bars 只放目标小节。bar 从 1 开始。harmony 是该小节完整的 {beat,name} 列表，使用当前显示调，从第 1 拍开始。grips 是整小节的 {beat,frets} 列表，六弦到一弦，空数组恢复自动按法。只写需要替换的字段。保留手改小节。多版比较从同一基线分别 fork。
4. 用 validate 或 diff 传 base 和 version 比较结果。检查范围、节奏和非和弦音提示，必要时只修正有问题的小节。非和弦音也可能是有意的经过音。不要把静态校验说成听过了。
5. preview 切换到候选版，用户可在播放条切换试听，播放需用户点击。只有用户决定采用后才 apply，revert 恢复原版。不要用 chart_create 的 fix 或直接写文件绕过版本检查。
