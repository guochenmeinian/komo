/**
 * 和弦的本地证据：每一小段里低音是什么、哪些音最响、最像哪几个和弦。
 * 模型单凭耳朵会把整首歌听成常见套路（把 Em7–A7–Am7–D7–Gmaj7 听成 Fmaj7–E7–Am7–Gm7–C7），给它这张表对着听。
 */
import { hann, RATE, spectrum } from "./audio.js";

const N = 16384, STEP = 0.1;
export const PITCHES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const KINDS: Record<string, number[]> = { "": [0, 4, 7], m: [0, 3, 7], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10] };

/** 每 0.1 秒一行，各 12 个数：C、C#……B 的占比 */
export interface Chroma { bass: number[][]; notes: number[][] }

export function chroma(x: Float32Array): Chroma {
  const w = hann(N), out: Chroma = { bass: [], notes: [] };
  const fold = (mag: Float32Array, low: number, high: number) => {
    const c = Array<number>(12).fill(0);
    for (let m = low; m < high; m++) {
      const at = 440 * 2 ** ((m - 69) / 12) * N / RATE, r = Math.max(0.6, at * 0.012);
      let top = 0;
      for (let i = Math.round(at - r); i <= Math.round(at + r); i++) top = Math.max(top, mag[i]);
      c[m % 12] += top;
    }
    const sum = c.reduce((a, b) => a + b, 0);
    return sum > 1e-3 ? c.map((v) => v / sum) : c.map(() => 0);
  };
  for (let t = 0; t < x.length / RATE; t += STEP) {
    const mag = spectrum(x, Math.round(t * RATE) - N / 2, N, w);
    out.bass.push(fold(mag, 28, 48)); out.notes.push(fold(mag, 48, 76));
  }
  return out;
}

const mean = (rows: number[][]) => Array.from({ length: 12 }, (_, i) => rows.reduce((s, r) => s + r[i], 0) / Math.max(1, rows.length));
const slice = (rows: number[][], from: number, to: number) => rows.slice(Math.max(0, Math.round(from / STEP)), Math.max(1, Math.round(to / STEP)));
const top = (v: number[], n: number) => v.map((x, i) => [x, i] as const).sort((a, b) => b[0] - a[0]).slice(0, n).filter(([x]) => x > 0.06).map(([x, i]) => `${PITCHES[i]}${Math.round(100 * x)}`).join(" ");

function likely(bass: number[], notes: number[]) {
  const size = Math.hypot(...notes) || 1, low = Math.hypot(...bass) || 1;
  return PITCHES.flatMap((name, root) => Object.entries(KINDS).map(([kind, steps]) => ({
    name: name + kind, fit: steps.reduce((s, d) => s + notes[(root + d) % 12], 0) / size / Math.sqrt(steps.length) + 0.5 * bass[root] / low,
  }))).sort((a, b) => b.fit - a.fit).slice(0, 3).map((c) => c.name).join(" ");
}

/** 每行从一次真实的起音开始，至少 0.4 秒：起音编号 | 秒 | 低音 | 最响的音 | 最像的和弦 */
export function evidence(c: Chroma, onsets: { time: number }[]): string {
  const rows: string[] = [];
  for (let i = 0; i < onsets.length;) {
    let next = i + 1;
    while (next < onsets.length && onsets[next].time - onsets[i].time < 0.4) next++;
    const from = onsets[i].time, to = Math.min(onsets[next]?.time ?? from + 2, from + 2);
    const bass = mean(slice(c.bass, from, to)), notes = mean(slice(c.notes, from, to));
    if (notes.some((v) => v > 0)) rows.push(`${i} | ${from.toFixed(2)} | ${top(bass, 3)} | ${top(notes, 6)} | ${likely(bass, notes)}`);
    i = next;
  }
  return rows.join("\n");
}
