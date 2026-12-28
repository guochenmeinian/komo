/**
 * 乐谱。音符存「哪根弦、什么音高」，品位由音高、调弦和变调夹算出来：
 *   3 弦空弦 G3 = 55，听到 E4 = 64，品位 = 64 − 55 = 9
 * 和弦任务后来才发现夹了变调夹时，已经扒好的音不用重扒。
 */
export interface Note { id: number; beat: number; string: number; midi: number; sure: number; /** 实际弹响的时间（秒）；手动加的音没有 */ time?: number }
export interface Chord { beat: number; name: string }
export interface Score {
  bpm: number;
  /** 每一拍的时间（秒），下标就是拍号；音符和和弦的 beat 是它的（小数）下标 */
  beats: number[];
  beatsPerBar: number;
  /** 第 1 小节第 1 拍是第几个 beat */
  firstBeat: number;
  key: string;
  capo: number;
  /** 从 1 弦（最细）到 6 弦的空弦音高 */
  tuning: number[];
  chords: Chord[];
  notes: Note[];
}

export const STANDARD = [64, 59, 55, 50, 45, 40];
export const MAX_FRET = 22;
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const noteName = (midi: number) => NAMES[midi % 12] + (Math.floor(midi / 12) - 1);

type Neck = Pick<Score, "tuning" | "capo">;
export const fretOf = (s: Neck, n: Pick<Note, "string" | "midi">) => n.midi - s.tuning[n.string - 1] - s.capo;
const playable = (s: Neck, string: number, midi: number) => { const f = fretOf(s, { string, midi }); return f >= 0 && f <= MAX_FRET; };

/** 这根弦弹不出这个音时换一根：先按得低，避开同一时刻已经占用的弦 */
export function placeOn(s: Neck, midi: number, wanted: number, taken: ReadonlySet<number> = new Set()): number | undefined {
  if (wanted >= 1 && wanted <= 6 && !taken.has(wanted) && playable(s, wanted, midi)) return wanted;
  return [1, 2, 3, 4, 5, 6].filter((n) => !taken.has(n) && playable(s, n, midi)).sort((a, b) => fretOf(s, { string: a, midi }) - fretOf(s, { string: b, midi }))[0];
}

/** 秒 → 拍（小数），首尾之外按相邻的间隔外推 */
export function beatAt(beats: number[], time: number): number {
  if (beats.length < 2) return 0;
  let i = beats.findIndex((b) => b > time) - 1;
  if (i === -2) i = beats.length - 2;
  if (i < 0) i = 0;
  return i + (time - beats[i]) / (beats[i + 1] - beats[i]);
}
export function timeAt(beats: number[], beat: number): number {
  if (beats.length < 2) return 0;
  const i = Math.max(0, Math.min(beats.length - 2, Math.floor(beat)));
  return beats[i] + (beat - i) * (beats[i + 1] - beats[i]);
}

/** 对齐到最近的十六分或三连音 */
export function snap(beat: number): number {
  const base = Math.floor(beat), part = beat - base;
  const grid = [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 1];
  // 三连音要明显更近才选，不然直的十六分会被拉过去
  const cost = (g: number) => Math.abs(part - g) + (g === 1 / 3 || g === 2 / 3 ? 0.04 : 0);
  return Math.round((base + grid.reduce((a, b) => cost(b) < cost(a) ? b : a)) * 1000) / 1000;
}

export const barOf = (s: Score, beat: number) => Math.floor((beat - s.firstBeat) / s.beatsPerBar + 1e-6) + 1;
export const barStart = (s: Score, bar: number) => s.firstBeat + (bar - 1) * s.beatsPerBar;
export const lastBar = (s: Score) => Math.max(1, barOf(s, s.beats.length - 1));

let counter = Date.now();
export const nextId = () => ++counter;

/** 同一时刻一根弦只能有一个音；撞了就换弦，换不了就丢掉 */
export function settle(s: Score): Score {
  const groups = new Map<number, Note[]>();
  for (const n of s.notes) groups.set(n.beat, [...groups.get(n.beat) ?? [], n]);
  const notes: Note[] = [];
  for (const beat of [...groups.keys()].sort((a, b) => a - b)) {
    const taken = new Set<number>(), heard = new Set<number>();
    for (const n of groups.get(beat)!.sort((a, b) => b.sure - a.sure)) {
      if (heard.has(n.midi)) continue;
      const string = placeOn(s, n.midi, n.string, taken);
      if (!string) continue;
      heard.add(n.midi); taken.add(string);
      notes.push(string === n.string ? n : { ...n, string, sure: Math.min(n.sure, 0.5) });
    }
  }
  // 第 0 小节放弱起；还有更早的音就把第 1 小节往前挪
  const { beatsPerBar } = s, start = Math.min(s.firstBeat, ...notes.map((n) => n.beat));
  const firstBeat = s.firstBeat - Math.max(0, Math.ceil((s.firstBeat - start) / beatsPerBar - 1e-6) - 1) * beatsPerBar;
  return { ...s, firstBeat, notes, chords: [...s.chords].sort((a, b) => a.beat - b.beat) };
}

/** 换一套拍子：音符按实际时间重新落位 */
export const rebeat = (s: Score, beats: number[]): Score =>
  ({ ...s, beats, notes: s.notes.map((n) => ({ ...n, beat: snap(beatAt(beats, n.time ?? timeAt(s.beats, n.beat))) })) });

export interface BarEdit {
  bar: number;
  /** null：这一小节的音不动；数组：整小节换成这些。beat 从 1 开始数 */
  notes: { beat: number; string: number; fret: number }[] | null;
  chords: { beat: number; name: string }[] | null;
}
export function applyEdits(s: Score, edits: BarEdit[]): Score {
  let { notes, chords } = s;
  for (const e of edits) {
    if (!Number.isInteger(e.bar) || e.bar < 0 || e.bar > lastBar(s)) throw new Error(`没有第 ${e.bar} 小节`);
    const start = barStart(s, e.bar), end = start + s.beatsPerBar;
    const outside = (x: { beat: number }) => x.beat < start - 1e-6 || x.beat >= end - 1e-6;
    const check = (beat: number) => { if (!(beat >= 1 && beat < s.beatsPerBar + 1)) throw new Error(`第 ${e.bar} 小节没有第 ${beat} 拍`); return Math.round((start + beat - 1) * 1000) / 1000; };
    if (e.notes) {
      notes = [...notes.filter(outside), ...e.notes.map((n) => {
        if (!Number.isInteger(n.string) || n.string < 1 || n.string > 6 || !Number.isInteger(n.fret) || n.fret < 0 || n.fret > MAX_FRET) throw new Error(`按不出 ${n.string} 弦 ${n.fret} 品`);
        return { id: nextId(), beat: check(n.beat), string: n.string, midi: s.tuning[n.string - 1] + s.capo + n.fret, sure: 1 };
      })];
    }
    if (e.chords) chords = [...chords.filter(outside), ...e.chords.map((c) => ({ beat: check(c.beat), name: c.name }))];
  }
  return settle({ ...s, notes, chords });
}

/** 给模型看的文字版，一小节一行：`12 | Am | 1:5/0 1.5:4/2` 是 拍:弦/品 */
export function describe(s: Score, only?: { from: number; to: number }): string {
  const bars = new Map<number, { chords: string[]; notes: string[] }>();
  const at = (beat: number) => { const b = barOf(s, beat); if (!bars.has(b)) bars.set(b, { chords: [], notes: [] }); return bars.get(b)!; };
  const pos = (beat: number) => Math.round((beat - barStart(s, barOf(s, beat)) + 1) * 100) / 100;
  for (const c of s.chords) at(c.beat).chords.push(`${pos(c.beat)}:${c.name}`);
  for (const n of s.notes) at(n.beat).notes.push(`${pos(n.beat)}:${n.string}/${fretOf(s, n)}${n.sure < 0.6 ? "?" : ""}`);
  return [...bars].filter(([b]) => !only || (b >= only.from && b <= only.to)).sort((a, b) => a[0] - b[0]).map(([b, v]) => `${b} | ${v.chords.join(" ")} | ${v.notes.join(" ")}`).join("\n");
}

/** 纯文本六线谱，一拍四格 */
export function toText(s: Score, title: string): string {
  const cell = (v: string) => v.padEnd(3, "-"), out = [title, `${Math.round(s.bpm)} BPM · ${s.key || "调未定"} · ${s.capo ? `变调夹 ${s.capo} 品` : "无变调夹"}`, ""];
  const first = Math.min(1, barOf(s, Math.min(barStart(s, 1), ...s.notes.map((n) => n.beat), ...s.chords.map((c) => c.beat)))), last = lastBar(s);
  for (let bar = first; bar <= last; bar += 2) {
    const names = s.tuning.map((m) => noteName(m).replace(/-?\d+$/, "").padEnd(2)), lines = names.map((n) => n + "|");
    let head = "   ";
    for (let b = bar; b < bar + 2 && b <= last; b++) {
      const start = barStart(s, b), steps = s.beatsPerBar * 4;
      const slot = (beat: number) => Math.min(steps - 1, Math.round((beat - start) * 4));
      const inside = (x: { beat: number }) => barOf(s, x.beat) === b;
      const chords = Array<string>(steps).fill("");
      for (const c of s.chords.filter(inside)) chords[slot(c.beat)] = c.name;
      let row = "";
      for (let i = 0; i < steps; i++) if (chords[i]) row = row.padEnd(i * 3 + (row.length > i * 3 ? 1 : 0)) + chords[i];
      head += row.padEnd(steps * 3 + 1);
      for (let str = 1; str <= 6; str++) {
        const cells = Array<string>(steps).fill("");
        for (const n of s.notes.filter(inside)) if (n.string === str) cells[slot(n.beat)] = String(fretOf(s, n));
        lines[str - 1] += cells.map(cell).join("") + "|";
      }
    }
    out.push(`[${bar}]`, head.trimEnd(), ...lines, "");
  }
  return out.join("\n");
}
