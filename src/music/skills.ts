/** 随应用带的两篇音乐技能。第一次启动时放进技能库，之后和别的技能一样能改能删，删了不会再放回来。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Skills } from "../memory/skills.js";

const STARTERS = [
  {
    name: "practise-song", title: "练一首歌", description: "用户想学、想练一首扒好的歌，问哪里难、怎么练，或者要练习计划时用",
    body: `## 什么时候用
用户想练一首已经扒好的歌，或者问哪几小节难、怎么安排练习。

## 步骤
1. song_read 读整首，先看清调、变调夹、速度和段落重复。
2. 挑出难的小节，说明具体难在哪：一拍内换把位、跨度超过 4 品、半拍以内换和弦、连续十六分音符。优先看用户选中的位置。谱面难点不代表用户弹得不稳。
3. 只有用户想跟练时才用 song_loop 循环对应小节，保留用户自己选择的速度。
4. 按法太难时给一个更简单的替代，用户同意后才用 song_edit 改。
5. 用户要长期练：用 trigger 建练习提醒，提醒里写清歌名和小节。
6. 用户说了自己的水平、习惯或练到哪了，用 memory_update 记下来，下次接着练。

## 容易出错的地方
- 谱是自动扒的，带 ? 的音先核对再当难点讲。
- 用户没有要求计划时就直接回答问题，不要擅自安排时间、速度或次数。

## 怎么算做好
回答能对应到具体的谱面信息，用户可以自行选择要不要跟练。`,
  },
  {
    name: "check-tab", title: "核对扒出来的谱", description: "用户说谱不对、和弦不对、某几小节听着不像，或者要检查一首扒好的谱时用",
    body: `## 什么时候用
用户觉得谱或和弦有错，或者想核对一遍。

## 步骤
1. 弄清是哪几小节。用户在谱上选中了小节（<context> 里的 selected bars）就用它；没说就先读整首，挑带 ? 的小节和跟调不合的和弦。
2. song_read 读这几小节，song_listen 听同一段原声，问具体的问题，例如「第 12 小节第 3 拍的低音是 E 还是 G」。
3. 听到的和谱不一样时，告诉用户哪一拍、原来是什么、应该是什么。用户要改就用 song_edit，整小节一起换，没错的音照抄。
4. 改完用 song_loop 循环这几小节，让用户自己听一遍。

## 容易出错的地方
- song_listen 也会听错。它和谱、和调都对不上时，说不确定，不要硬改。
- 整首的拍子或调都错了，改小节没有用，建议重新扒，先说明手改过的内容会丢。

## 怎么算做好
每处改动都说得出是哪一拍、依据是什么，用户听过确认。`,
  },
];

export function addMusicSkills(skills: Skills) {
  const file = join(skills.dir, ".music.json");
  let given: string[] = [];
  try { given = JSON.parse(readFileSync(file, "utf8")); } catch { /* 第一次 */ }
  const fresh = STARTERS.filter((s) => !given.includes(s.name));
  if (!fresh.length) return;
  for (const s of fresh) if (!existsSync(join(skills.dir, s.name))) skills.create(s);
  mkdirSync(skills.dir, { recursive: true });
  writeFileSync(file, JSON.stringify([...given, ...fresh.map((s) => s.name)]));
}
