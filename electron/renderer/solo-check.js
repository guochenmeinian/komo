// 写完一段 solo 后按整句检查，指出听感上的毛病。逐音的度数看不出这些：全是和弦音的一段照样可以很难听。
import { TUNING } from "./chords.js";

const percent = x => Math.round(x * 100) + "%";
/** 两小节的起音位置像不像，1 是一样 */
function alike(a, b) {
  const both = a.filter(x => b.includes(x)).length;
  return both / (a.length + b.length - both || 1);
}

/** bars: [{ bar, beats, notes, outside }]，notes 的拍从 0 数，outside 是不在和弦里的音数。四小节以上才看得出句子 */
export function review(bars) {
  const played = bars.filter(b => b.notes.length), issues = [];
  if (played.length < 4) return issues;
  const line = [];
  let start = 0;
  for (const b of bars) {
    // 双音只看最高的一个
    for (const beat of [...new Set(b.notes.map(n => n.beat))]) {
      const same = b.notes.filter(n => n.beat === beat);
      line.push({ at:start + beat, long:Math.max(...same.map(n => n.length ?? .5)), midi:Math.max(...same.map(n => TUNING[n.string - 1] + n.fret + (n.bend ?? 0))) });
    }
    start += b.beats;
  }
  const rhythm = b => [...new Set(b.notes.map(n => Math.round(n.beat * 4) / 4))], all = played.map(rhythm);
  const back = all.filter((r, i) => all.some((o, j) => j !== i && alike(r, o) >= .7)).length;
  if (back < played.length * .4) issues.push(`动机没有回来：${played.length} 小节里只有 ${back} 小节的节奏在别处出现过。选开头最好的一句，让它的节奏至少再出现两次`);
  const long = line.filter(n => n.long >= 1.5).length, need = Math.ceil(played.length / 4);
  if (long < need) issues.push(`长音太少：一拍半以上的只有 ${long} 个，至少要 ${need} 个，放在句尾`);
  const rests = line.filter((n, i) => (line[i + 1]?.at ?? start) - n.at - n.long >= .95).length;
  if (rests < Math.floor(played.length / 4)) issues.push(`没有喘气：一拍以上的停顿只有 ${rests} 处，每四小节至少留一处`);
  const steps = line.slice(1).map((n, i) => n.midi - line[i].midi), down = steps.filter(x => x < 0).length / steps.length, leaps = steps.filter(x => Math.abs(x) >= 5).length / steps.length;
  if (down > .56) issues.push(`一直往下走：${percent(down)} 的进行是下行。让几句往上问、停在高处`);
  if (leaps > .25) issues.push(`跳得太碎：${percent(leaps)} 是四度以上的跳进，听着像分解和弦。跳一次后用级进或重复音接住`);
  const notes = played.reduce((n, b) => n + b.notes.length, 0), outside = played.reduce((n, b) => n + b.outside, 0);
  if (outside / notes < .12) issues.push(`几乎全是和弦音（${percent(1 - outside / notes)}），像琶音练习。长音可以停在九音、十一音、十三音，强拍前加经过音`);
  return issues;
}
