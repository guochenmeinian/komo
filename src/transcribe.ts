/**
 * 扒谱。和弦任务听整首；六线谱切成十几秒一段，几段同时跑，跑完一段就能看一段。
 * 两边互不等待：六线谱只记弦和音高，变调夹和调弦定下来之后品位自动对上。
 */
import { retrack, type Analysis } from "./audio.js";
import type { Ask, Input } from "./codex.js";
import { beatAt, nextId, noteName, placeOn, snap, STANDARD, type Note, type Score } from "./score.js";

const num = { type: "number" }, int = { type: "integer" }, str = { type: "string" };
const obj = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items: object) => ({ type: "array", items });

export interface Frame { time: number; path: string }
export type Harmony = Pick<Score, "bpm" | "beats" | "beatsPerBar" | "firstBeat" | "key" | "capo" | "tuning" | "chords">;

export async function findHarmony(ask: Ask, a: Analysis, audio: string, frames: Frame[], signal?: AbortSignal): Promise<Harmony> {
  const onset = (description: string) => ({ ...int, description });
  const schema = obj({
    bpm: { ...num, description: "tempo of the notated beat" }, beatsPerBar: int,
    firstDownbeat: onset("onset number of beat 1 of the first full bar; pickup notes come before it"),
    key: { ...str, description: "sounding key, e.g. G major or E minor" },
    capo: { ...int, description: "capo fret, 0 if none" },
    tuning: { ...list(int), description: "open-string MIDI pitches without capo, string 1 (thinnest) to string 6" },
    chords: list(obj({ onset: onset("onset number where the chord starts"), name: { ...str, description: "sounding chord, e.g. Am7, D/F#" } })),
  });
  const input: Input[] = [
    { type: "text", text: `The full recording is attached. Signal analysis found these onsets, as number:seconds. The times are accurate; refer to moments by onset number.\n${a.onsets.map((o, i) => `${i}:${o.time.toFixed(2)}`).join(" ")}\n\nGive the tempo, meter, first downbeat, key, capo, tuning, and every chord change. A naive beat tracker guessed ${a.bpm} BPM; it is often off by a factor such as 2, 1/2, 3/2 or 2/3, so work the tempo out from the onset spacing and the feel. If a frame shows notation, a tempo mark, tab or chord names, read them and trust them. Name chords as they sound, not as shapes above a capo. Use capo 0 and tuning [${STANDARD}] unless there is evidence otherwise. Only list a chord when it changes.` },
    { type: "localAudio", path: audio },
    ...frames.flatMap((f): Input[] => [{ type: "text", text: `Frame at ${f.time.toFixed(1)}s:` }, { type: "localImage", path: f.path }]),
  ];
  const r = await ask<{ bpm: number; beatsPerBar: number; firstDownbeat: number; key: string; capo: number; tuning: number[]; chords: { onset: number; name: string }[] }>({ system: "You are an expert guitarist who works out songs by ear. Answer from the attached audio and frames.", input, schema, signal });
  const beatsPerBar = r.beatsPerBar >= 2 && r.beatsPerBar <= 12 ? r.beatsPerBar : 4;
  const tuning = r.tuning.length === 6 && r.tuning.every((m, i) => Math.abs(m - STANDARD[i]) <= 7) ? r.tuning : STANDARD;
  const heard = r.chords.flatMap((c) => a.onsets[c.onset] && c.name.trim() ? [{ time: a.onsets[c.onset].time, name: c.name.trim().slice(0, 12) }] : []);
  const down = a.onsets[r.firstDownbeat]?.time;
  const { bpm, beats } = r.bpm >= 30 && r.bpm <= 260 ? retrack(a, r.bpm, [...heard.map((c) => c.time), ...(down === undefined ? [] : [down])]) : a;
  const chords = heard.map((c) => ({ beat: Math.round(beatAt(beats, c.time) * 2) / 2, name: c.name })).filter((c, i, all) => i === 0 || c.name !== all[i - 1].name);
  return {
    bpm, beats, beatsPerBar, tuning, key: r.key, capo: r.capo >= 0 && r.capo <= 12 ? r.capo : 0,
    firstBeat: alignBar(chords.map((c) => c.beat), beatsPerBar, down === undefined ? 0 : Math.round(beatAt(beats, down))),
    chords,
  };
}

/** 和弦多半在第 1 拍换。换和弦明显集中在别的拍上，就是强拍找错了，把小节线挪过去 */
export function alignBar(changes: number[], beatsPerBar: number, firstBeat: number): number {
  const count = Array<number>(beatsPerBar).fill(0);
  for (const b of changes) if (Number.isInteger(b)) count[(((b - firstBeat) % beatsPerBar) + beatsPerBar) % beatsPerBar]++;
  const best = count.indexOf(Math.max(...count));
  return changes.length >= 4 && count[best] >= 2 * count[0] + 2 ? firstBeat + best : firstBeat;
}

export interface Segment { index: number; start: number; end: number; first: number; last: number }
/** 按起音切段：每段不超过 14 秒、60 个起音，切在音最疏的地方 */
export function segments(a: Analysis): Segment[] {
  const out: Segment[] = [];
  for (let first = 0; first < a.onsets.length;) {
    let last = first;
    while (last + 1 < a.onsets.length && a.onsets[last + 1].time - a.onsets[first].time < 14 && last + 1 - first < 60) last++;
    if (last + 1 < a.onsets.length) {
      let cut = last, gap = 0;
      for (let i = first + Math.floor((last - first) * 0.7); i <= last; i++) {
        const g = a.onsets[i + 1].time - a.onsets[i].time;
        if (g > gap) { gap = g; cut = i; }
      }
      last = cut;
    }
    out.push({ index: out.length, first, last, start: Math.max(0, a.onsets[first].time - 0.3), end: Math.min(a.duration, (a.onsets[last + 1]?.time ?? a.onsets[last].time + 2) + 0.1) });
    first = last + 1;
  }
  return out;
}

/** beats 用函数取：等模型回答的这段时间里，和弦任务可能已经把拍子改对了 */
export async function readSegment(ask: Ask, a: Analysis, beats: () => number[], seg: Segment, audio: string, frames: Frame[], signal?: AbortSignal): Promise<Note[]> {
  const schema = obj({ notes: list(obj({
    onset: { ...int, description: "onset number from the table" }, midi: int,
    string: { ...int, description: "1 = high E, 6 = low E" }, sure: { ...num, description: "0 to 1: how sure you are of pitch and string" },
  })) });
  const table = a.onsets.slice(seg.first, seg.last + 1).map((o, i) => `${seg.first + i} | ${(o.time - seg.start).toFixed(2)} | ${o.strength} | ${o.pitches.map((p) => `${noteName(p.midi)}(${p.midi}):${p.weight}`).join(" ")}`).join("\n");
  const input: Input[] = [
    { type: "text", text: `Write the guitar part of this clip as tablature.

Signal analysis found these onsets. Columns: onset number | seconds in clip | strength | candidate pitches with weight.
${table}

The onset times are accurate. The candidates are not: they include overtones (often one or two octaves above the real note), strings still ringing from earlier onsets, and other instruments. A real note may be missing. Listen to the clip to decide what the guitar newly plays at each onset. A picked arpeggio usually has one new note per onset; a strum has several. Leave out onsets the guitar does not play, and do not repeat a note that is only ringing on.

If a frame shows tablature or a chord name on screen, read it and match it to the onsets; it outranks your ear.

Choose strings the way a guitarist would: follow the visible left hand in the frames when it is clear, otherwise stay in one hand position and keep chord shapes. Use a low "sure" when you are guessing.` },
    { type: "localAudio", path: audio },
    ...frames.flatMap((f): Input[] => [{ type: "text", text: `Frame at ${(f.time - seg.start).toFixed(2)}s in clip:` }, { type: "localImage", path: f.path }]),
  ];
  const { notes } = await ask<{ notes: { onset: number; midi: number; string: number; sure: number }[] }>({ system: "You are an expert guitar transcriber. Answer from the attached audio, frames and onset table.", input, schema, signal });
  return notes.flatMap((n) => {
    if (n.onset < seg.first || n.onset > seg.last || !Number.isInteger(n.midi)) return [];
    // 这时还不知道调弦，低到 C2 都先收下，等和弦任务定了再换弦
    if (n.midi < 36 || n.midi > 88) return [];
    const string = n.string >= 1 && n.string <= 6 ? n.string : placeOn({ tuning: STANDARD, capo: 0 }, n.midi, 0) ?? 6;
    const { time } = a.onsets[n.onset];
    return [{ id: nextId(), time, beat: snap(beatAt(beats(), time)), string, midi: n.midi, sure: Math.max(0, Math.min(1, n.sure)) }];
  });
}
