/** 排弦：同一个音在指板上有好几个位置，选离左手最近、换把最少的那条路线。 */
import { MAX_FRET, type Note } from "./score.js";

export interface Hand { time: number; /** 食指在第几品 */ fret: number }

/** 这一刻左手在哪：前后两张截图之间按时间插值，离截图超过 2 秒就不猜 */
function handAt(hands: Hand[], time: number): number | undefined {
  const before = hands.filter((h) => h.time <= time).at(-1), after = hands.find((h) => h.time > time);
  const near = [before, after].filter((h): h is Hand => !!h && Math.abs(h.time - time) <= 2);
  if (near.length < 2) return near[0]?.fret;
  const [a, b] = near;
  return a.fret + (b.fret - a.fret) * (time - a.time) / (b.time - a.time);
}

export function finger(notes: Note[], hands: Hand[], tuning: number[]): Note[] {
  if (!hands.length) return notes;
  const sorted = [...hands].sort((a, b) => a.time - b.time), groups = new Map<number, Note[]>();
  for (const n of notes) groups.set(n.time!, [...groups.get(n.time!) ?? [], n]);
  type Way = { strings: number[]; at: number; cost: number; from?: Way };
  let ways: Way[] = [];
  const order = [...groups.keys()].sort((a, b) => a - b);
  for (const time of order) {
    const group = groups.get(time)!, hand = handAt(sorted, time), next: Way[] = [];
    const place = (i: number, strings: number[]) => {
      if (i < group.length) {
        let any = false;
        for (let s = 1; s <= 6; s++) { const f = group[i].midi - tuning[s - 1]; if (f >= 0 && f <= MAX_FRET && !strings.includes(s)) { any = true; place(i + 1, [...strings, s]); } }
        if (!any) place(i + 1, [...strings, group[i].string]);
        return;
      }
      const frets = strings.map((s, k) => group[k].midi - tuning[s - 1]).filter((f) => f > 0);
      const low = frets.length ? Math.min(...frets) : undefined, wide = frets.length ? Math.max(...frets) - low! : 0;
      // 一只手不挪动能按到食指前一品到后四品
      let cost = Math.max(0, wide - 4) * 3 + strings.filter((s, k) => s !== group[k].string).length * 0.6;
      if (hand !== undefined) {
        for (const f of frets) cost += Math.max(0, hand - 1 - f, f - hand - 4);
        // 手在高把位时，中间插一个空弦很少见
        if (hand > 4) cost += 2 * (strings.length - frets.length);
      }
      if (!next.length || cost < 60) next.push({ strings, at: low ?? -1, cost });
    };
    place(0, []);
    for (const w of next) {
      let best: Way | undefined, sum = Infinity;
      for (const p of ways) { const c = p.cost + (w.at < 0 || p.at < 0 ? 0 : 0.25 * Math.max(0, Math.abs(w.at - p.at) - 2)); if (c < sum) { sum = c; best = p; } }
      if (best) { w.cost += sum; w.from = best; }
    }
    ways = next;
  }
  const picked = new Map<Note, number>();
  let way: Way | undefined = ways.reduce<Way | undefined>((a, b) => a && a.cost <= b.cost ? a : b, undefined);
  for (let i = order.length - 1; i >= 0 && way; i--, way = way.from) groups.get(order[i])!.forEach((n, k) => picked.set(n, way!.strings[k]));
  return notes.map((n) => ({ ...n, string: picked.get(n) ?? n.string }));
}
