/**
 * 本地音频分析：起音时刻、节拍、每个起音的候选音高。
 * 模型听得出和弦和音色，但报不准时间（23 秒的片段里会漂半秒以上），所以时间全部由这里给，
 * 模型只能按编号引用起音，再挑音高和弦。
 */
import { spawn } from "node:child_process";
import { chroma, type Chroma } from "./harmony.js";

export const RATE = 22050;
const HOP = 256;

export interface Onset { time: number; strength: number; pitches: { midi: number; weight: number }[]; /** 弹响之后音高又滑了几个半音：推弦、滑音 */ glides?: Glide[] }
export interface Glide { midi: number; by: number; over: number }
export interface Analysis { duration: number; bpm: number; beats: number[]; onsets: Onset[]; chroma?: Chroma; /** 130 Hz 以下的起音强度，一帧一个 */ low?: Float32Array }

export async function decode(file: string, signal?: AbortSignal): Promise<Float32Array<ArrayBuffer>> {
  const child = spawn("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { stdio: ["ignore", "pipe", "pipe"], signal });
  const parts: Buffer[] = [];
  let problem = "";
  child.stdout.on("data", (b: Buffer) => parts.push(b));
  child.stderr.on("data", (b: Buffer) => { problem += b; });
  await new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => code ? reject(new Error(`读不出音频：${problem.trim().slice(-300)}`)) : resolve());
  });
  const all = Buffer.concat(parts);
  return new Float32Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.length & ~3)));
}

/** 原地基 2 FFT，返回前一半的幅度 */
export function spectrum(x: Float32Array, from: number, size: number, window: Float32Array): Float32Array {
  const re = new Float32Array(size), im = new Float32Array(size);
  for (let i = 0; i < size; i++) re[i] = (x[from + i] ?? 0) * window[i];
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= size; len <<= 1) {
    const angle = -2 * Math.PI / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(angle * k), s = Math.sin(angle * k);
      for (let i = k; i < size; i += len) {
        const j = i + half, a = re[j] * c - im[j] * s, b = re[j] * s + im[j] * c;
        re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b;
      }
    }
  }
  const mag = new Float32Array(size >> 1);
  for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(re[i], im[i]);
  return mag;
}
export const hann = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));

/** 每一帧新增了多少能量 */
function flux(x: Float32Array, top = 512): Float32Array {
  const size = 1024, w = hann(size), frames = Math.max(1, Math.ceil(x.length / HOP));
  const out = new Float32Array(frames);
  let before: Float32Array | undefined;
  for (let f = 0; f < frames; f++) {
    const mag = spectrum(x, f * HOP - size / 2, size, w);
    for (let i = 0; i < mag.length; i++) mag[i] = Math.log1p(20 * mag[i]);
    if (before) for (let i = 2; i < top; i++) out[f] += Math.max(0, mag[i] - before[i]);
    before = mag;
  }
  let max = 1e-9;
  for (const v of out) max = Math.max(max, v);
  return out.map((v) => v / max);
}

function peaks(env: Float32Array): number[] {
  const found: number[] = [], reach = Math.round(0.1 * RATE / HOP), gap = Math.round(0.055 * RATE / HOP);
  for (let i = 1; i < env.length - 1; i++) {
    let sum = 0, n = 0, top = true;
    for (let j = Math.max(0, i - reach); j <= Math.min(env.length - 1, i + reach); j++) {
      sum += env[j]; n++;
      if (Math.abs(j - i) <= 3 && env[j] > env[i]) top = false;
    }
    if (!top || env[i] < 0.07 || env[i] < 1.5 * sum / n) continue;
    if (found.length && i - found.at(-1)! < gap) { if (env[i] > env[found.at(-1)!]) found[found.length - 1] = i; continue; }
    found.push(i);
  }
  return found;
}

/** 自相关估速度，再用动态规划跟拍（Ellis 2007），速度有起伏也跟得住 */
export function trackBeats(env: Float32Array, known?: number): { bpm: number; beats: number[] } {
  const fps = RATE / HOP;
  let best = 0, period = fps * 0.5;
  const corr = (lag: number) => { let s = 0; for (let i = lag; i < env.length; i++) s += env[i] * env[i - lag]; return s / Math.max(1, env.length - lag); };
  if (known) period = fps * 60 / known;
  else for (let lag = Math.round(fps * 60 / 200); lag <= Math.round(fps * 60 / 50); lag++) {
    if (lag >= env.length) break;
    const score = (corr(lag) + 0.5 * corr(lag * 2)) * Math.exp(-0.5 * (Math.log2(lag / (fps * 60 / 105)) / 0.7) ** 2);
    if (score > best) { best = score; period = lag; }
  }
  // 速度已知时拍距几乎不许变，不然会被弱拍上的强音带跑；60 仍允许每拍一成左右的快慢
  const tight = known ? 60 : 4;
  const smooth = env.map((_, i) => { let s = 0; for (let k = -3; k <= 3; k++) s += (env[i + k] ?? 0) * Math.exp(-k * k / 4); return s; });
  const score = Float32Array.from(smooth), from = new Int32Array(env.length).fill(-1);
  for (let i = 0; i < env.length; i++) {
    let top = 0;
    for (let j = i - Math.round(period * 2); j <= i - Math.round(period / 2); j++) {
      if (j < 0) continue;
      const v = score[j] - tight * Math.log((i - j) / period) ** 2;
      if (v > top) { top = v; from[i] = j; }
    }
    score[i] += top;
  }
  let end = env.length - 1;
  for (let i = Math.max(0, env.length - Math.round(period * 1.5)); i < env.length; i++) if (score[i] > score[end]) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = from[i]) beats.unshift(i / fps);
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).sort((a, b) => a - b);
  // 帧移 11.6ms，单拍间隔有舍入误差；用首尾平均，少量漏拍时退回中位数
  const mid = gaps[gaps.length >> 1] ?? 0.5, mean = gaps.length ? (beats.at(-1)! - beats[0]) / gaps.length : mid;
  return { bpm: Math.round(600 / (Math.abs(mean - mid) < mid * 0.03 ? mean : mid)) / 10, beats };
}

/** 知道速度之后重新对拍。anchors 是一定落在拍上的时刻（强拍、换和弦），用来定相位 */
export function retrack(a: Analysis, bpm: number, anchors: number[]): Pick<Analysis, "bpm" | "beats"> {
  const env = new Float32Array(Math.ceil(a.duration * RATE / HOP));
  const put = (time: number, v: number) => { const i = Math.round(time * RATE / HOP); if (i < env.length) env[i] = Math.max(env[i], v); };
  for (const o of a.onsets) put(o.time, 0.15 + 0.15 * o.strength);
  for (const t of anchors) put(t, 3);
  const { beats } = trackBeats(env, bpm), gap = 60 / bpm;
  // 前奏和尾音没有起音，跟拍会断在那里：按速度补满
  while (beats.length && beats[0] > gap) beats.unshift(beats[0] - gap);
  while (beats.length && beats.at(-1)! + gap < a.duration) beats.push(beats.at(-1)! + gap);
  return { bpm, beats: beats.map((b) => Math.round(b * 1000) / 1000) };
}

/**
 * 有伴奏或节拍器的歌速度不变，一把固定的尺子比逐拍跟踪可靠（跟踪会在切分多的地方滑半拍）。
 * 换和弦大多落在小节头或小节正中，用它找尺子的速度和起点；对不上的返回 undefined，说明速度有起伏。
 */
export function steady(a: Analysis, bpm: number, beatsPerBar: number, changes: number[]): { bpm: number; beats: number[]; firstBeat: number } | undefined {
  if (changes.length < 8) return;
  const near = (x: number, width: number) => Math.exp(-0.5 * ((x - Math.round(x)) / width) ** 2);
  const loud = a.onsets.reduce((s, o) => s + o.strength, 0) || 1;
  let best = { score: -1, gap: 0, start: 0 };
  for (let k = -40; k <= 40; k++) {
    const gap = 60 / (bpm * (1 + k * 0.0005)), bar = gap * beatsPerBar;
    for (let start = 0; start < bar; start += 0.02) {
      let score = 0;
      for (const t of changes) score += near((t - start) / bar, 0.06) + (beatsPerBar === 4 ? 0.6 * near((t - start) / bar * 2, 0.12) : 0);
      score /= changes.length;
      for (const o of a.onsets) score += 2.5 * o.strength / loud * near((o.time - start) / gap, 0.1);
      if (score > best.score) best = { score, gap, start };
    }
  }
  const { gap } = best, bar = gap * beatsPerBar;
  let { start } = best;
  // 切分多的时候起点容易差半拍：底鼓和贝斯多半落在小节头，哪个起点上低频的起音强就用哪个
  if (a.low) {
    const fps = RATE / HOP, low = a.low;
    const punch = (s: number) => { let sum = 0, n = 0; for (let t = s; t < a.duration; t += bar, n++) { const i = Math.round(t * fps); let top = 0; for (let k = i - 3; k <= i + 3; k++) top = Math.max(top, low[k] ?? 0); sum += top; } return sum / Math.max(1, n); };
    const winner = [start, start - gap / 2, start + gap / 2].map((s) => ({ s: ((s % bar) + bar) % bar, v: 0 })).map((o) => ({ ...o, v: punch(o.s) })).reduce((x, y) => y.v > x.v * 1.1 ? y : x);
    start = winner.s;
  }
  // 开头没有声音的小节不要
  while (a.onsets.length && start + bar <= a.onsets[0].time + gap * 0.1) start += bar;
  // 后半小节才进来的是弱起，算第 0 小节
  if (a.onsets.length && a.onsets[0].time - start > bar / 2) start += bar;
  // 起音相对八分网格的集中度：全贴着网格是 1，速度有起伏时各处相位不同，互相抵消，接近 0
  let x = 0, y = 0;
  for (const o of a.onsets) { const p = 4 * Math.PI * (o.time - start) / gap; x += o.strength * Math.cos(p); y += o.strength * Math.sin(p); }
  if (Math.hypot(x, y) / loud < 0.3) return;
  const before = Math.ceil(start / gap), beats: number[] = [];
  for (let i = -before; start + i * gap < a.duration + gap; i++) beats.push(Math.round((start + i * gap) * 1000) / 1000);
  return { bpm: Math.round(600 / gap) / 10, beats, firstBeat: before };
}

const FFT = 8192, LOW = 38, HIGH = 88;
/** 谐波叠加：先取最强的音，减掉它的谐波再找下一个 */
function pitchesAt(x: Float32Array, start: number, end: number, w: Float32Array) {
  const from = Math.round((start + 0.015) * RATE), length = Math.min(FFT, Math.max(2048, Math.round((end - start) * RATE)));
  const cut = (at: number, n: number) => { const c = new Float32Array(FFT); const h = n === FFT ? w : hann(n); for (let i = 0; i < n; i++) c[i] = (x[at + i] ?? 0) * h[i]; return c; };
  const one = new Float32Array(FFT).fill(1);
  const now = spectrum(cut(from, length), 0, FFT, one);
  const prior = spectrum(cut(from - 300 - 2048, 2048), 0, FFT, one);
  // 前一个音的余音还在响：扣掉一部分，突出新弹的音
  const scale = length / 2048;
  const mag = now.map((v, i) => Math.sqrt(Math.max(0, v - 0.6 * scale * prior[i])));
  const near = (hz: number) => {
    const c = hz * FFT / RATE, r = Math.max(1, c * 0.015);
    let best = 0, at = 0;
    for (let i = Math.floor(c - r); i <= Math.ceil(c + r); i++) if ((mag[i] ?? 0) > best) { best = mag[i]; at = i; }
    return { best, at };
  };
  const out: { midi: number; weight: number }[] = [];
  let first = 0;
  for (let n = 0; n < 6; n++) {
    let top = 0, midi = 0;
    for (let m = LOW; m <= HIGH; m++) {
      const f0 = 440 * 2 ** ((m - 69) / 12);
      let s = 0;
      for (let h = 1; h <= 6; h++) s += near(f0 * h).best * 0.8 ** (h - 1);
      if (near(f0).best < 0.15 * s) s *= 0.6;
      if (s > top) { top = s; midi = m; }
    }
    first ||= top;
    if (!midi || top < 0.3 * first) break;
    out.push({ midi, weight: Math.round(100 * top / first) / 100 });
    const f0 = 440 * 2 ** ((midi - 69) / 12);
    for (let h = 1; h <= 8; h++) { const { at } = near(f0 * h); for (let i = at - 4; i <= at + 4; i++) if (i >= 0 && i < mag.length) mag[i] *= 0.15; }
  }
  return out;
}

/** 跟着一个音走：每 23 毫秒看一次它的音高，和弹响时差了多少 */
export function glide(x: Float32Array, start: number, end: number, midi: number): Glide | undefined {
  const size = 4096, width = 2048, w = new Float32Array(size), h = hann(width), step = HOP * 2;
  w.set(h);
  const mags: Float32Array[] = [];
  for (let at = Math.round((start + 0.02) * RATE); at + width * 0.7 < end * RATE && mags.length < 30; at += step) mags.push(spectrum(x, at, size, w));
  if (mags.length < 4) return;
  const salience = (mag: Float32Array, m: number) => {
    const f0 = 440 * 2 ** ((m - 69) / 12) * size / RATE;
    let s = 0;
    for (let k = 1; k <= 5; k++) { const c = f0 * k, i = Math.floor(c); if (i + 1 < mag.length) s += (mag[i] + (mag[i + 1] - mag[i]) * (c - i)) * 0.8 ** (k - 1); }
    return s;
  };
  // 相邻两帧最多走 0.8 个半音，跳去别的音不算
  const near = (mag: Float32Array, from: number, reach: number) => {
    let best = -1, at = from;
    for (let d = -reach; d <= reach + 1e-6; d += 0.1) { const m = from + d; if (Math.abs(m - midi) > 4.6) continue; const s = salience(mag, m) * (1 - 0.08 * Math.abs(d)); if (s > best) { best = s; at = m; } }
    return { at, level: best };
  };
  const first = near(mags[0], midi, 0.6), path = [first.at];
  for (const mag of mags.slice(1)) { const next = near(mag, path.at(-1)!, 0.8); if (next.level < 0.2 * first.level) break; path.push(next.at); }
  if (path.length < 4) return;
  const base = (path[0] + path[1]) / 2;
  // 到了那个高度还要停住两帧，免得把杂音当成滑动
  let by = 0, over = 0;
  for (let i = 2; i < path.length; i++) { const d = Math.abs(path[i] - base) < Math.abs(path[i - 1] - base) ? path[i] - base : path[i - 1] - base; if (Math.sign(path[i] - base) === Math.sign(path[i - 1] - base) && Math.abs(d) > Math.abs(by) + 0.15) { by = d; over = i * step / RATE; } }
  return Math.abs(by) >= 0.7 ? { midi, by: Math.round(by * 10) / 10, over: Math.round(over * 100) / 100 } : undefined;
}

export function analyze(x: Float32Array): Analysis {
  const env = flux(x), at = peaks(env), { bpm, beats } = trackBeats(env), w = hann(FFT);
  const time = (f: number) => f * HOP / RATE;
  return {
    chroma: at.length ? chroma(x) : undefined, low: flux(x, 7),
    duration: x.length / RATE, bpm, beats: beats.map((b) => Math.round(b * 1000) / 1000),
    onsets: at.map((f, i) => {
      const end = i + 1 < at.length ? time(at[i + 1]) : time(f) + 0.4, pitches = pitchesAt(x, time(f), end, w);
      // 52 以下多半是贝斯在动
      const glides = pitches.slice(0, 2).filter((p) => p.midi >= 52).flatMap((p) => glide(x, time(f), Math.min(end, time(f) + 0.7), p.midi) ?? []);
      return { time: Math.round(time(f) * 1000) / 1000, strength: Math.round(env[f] * 100) / 100, pitches, ...(glides.length && { glides }) };
    }),
  };
}
