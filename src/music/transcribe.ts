/**
 * 扒谱。和弦任务听整首；六线谱切成十几秒一段，几段同时跑，跑完一段就能看一段。
 * 两边互不等待：六线谱只记弦和音高，变调夹和调弦定下来之后品位自动对上。
 */
import { retrack, steady, type Analysis } from "./audio.js";
import type { Ask, Input } from "./codex.js";
import { finger } from "./fingering.js";
import { evidence } from "./harmony.js";
import { beatAt, nextId, noteName, placeOn, played, snap, STANDARD, TECHNIQUES, type Note, type Score } from "./score.js";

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
    { type: "text", text: `The full recording is attached. Signal analysis found these onsets, as number:seconds. The times are accurate; refer to moments by onset number.\n${a.onsets.map((o, i) => `${i}:${o.time.toFixed(2)}`).join(" ")}\n\nGive the tempo, meter, first downbeat, key, capo, tuning, and every chord change. A naive beat tracker guessed ${a.bpm} BPM; it is often off by a factor such as 2, 1/2, 3/2 or 2/3, so work the tempo out from the onset spacing and the feel. If a frame shows notation, a tempo mark, tab or chord names, read them and trust them. Name chords as they sound, not as shapes above a capo. Use capo 0 and tuning [${STANDARD}] unless there is evidence otherwise. Only list a chord when it changes.${a.chroma ? `

Measured pitch content, one row per short slice. Columns: onset where the slice starts | seconds | bass notes with share in % | loudest notes with share in % | chord templates that fit best. The shares are measurements; the templates are only a rough guess, and a solo line on top adds non-chord notes.
${evidence(a.chroma, a.onsets)}

Work from this table, not from a progression that sounds familiar. Find where the pattern repeats and compare the repeats: chords usually change on a downbeat or mid-bar, normally where a new bass note is struck. Give the onset of that note, on the beat, looking it up in the full onset list; it need not be the first onset of a row. A solo note played early does not move the chord. A chord whose root or third is nearly absent from the table is wrong. The key must agree with the loudest notes over the whole song.` : ""}` },
    { type: "localAudio", path: audio },
    ...frames.flatMap((f): Input[] => [{ type: "text", text: `Frame at ${f.time.toFixed(1)}s:` }, { type: "localImage", path: f.path }]),
  ];
  const r = await ask<{ bpm: number; beatsPerBar: number; firstDownbeat: number; key: string; capo: number; tuning: number[]; chords: { onset: number; name: string }[] }>({ system: "You are an expert guitarist who works out songs by ear. Answer from the attached audio, measurements and frames.", input, schema, effort: "medium", signal });
  const beatsPerBar = r.beatsPerBar >= 2 && r.beatsPerBar <= 12 ? r.beatsPerBar : 4;
  const tuning = r.tuning.length === 6 && r.tuning.every((m, i) => Math.abs(m - STANDARD[i]) <= 7) ? r.tuning : STANDARD;
  const heard = r.chords.flatMap((c) => a.onsets[c.onset] && c.name.trim() ? [{ time: a.onsets[c.onset].time, name: c.name.trim().slice(0, 12) }] : []);
  const down = a.onsets[r.firstDownbeat]?.time;
  const fixed = r.bpm >= 30 && r.bpm <= 260 ? steady(a, r.bpm, beatsPerBar, heard.map((c) => c.time)) : undefined;
  if (fixed) {
    // 旋律常比和弦抢先进来，模型引用的起音会差一拍以内：四拍子归到最近的小节头或小节正中，差不多近时取小节头
    const { firstBeat } = fixed;
    const chords = heard.map((c) => {
      const beat = beatAt(fixed.beats, c.time), at = (step: number, from: number) => from + Math.round((beat - from) / step) * step;
      const head = at(4, firstBeat), half = at(4, firstBeat + 2);
      const grid = Math.abs(beat - head) <= Math.abs(beat - half) + 0.3 ? head : half;
      return { beat: beatsPerBar === 4 ? grid : Math.round(beat * 2) / 2, name: c.name };
    });
    return { ...fixed, beatsPerBar, tuning, key: r.key, capo: r.capo >= 0 && r.capo <= 12 ? r.capo : 0, chords: tidy(chords) };
  }
  const { bpm, beats } = r.bpm >= 30 && r.bpm <= 260 ? retrack(a, r.bpm, [...heard.map((c) => c.time), ...(down === undefined ? [] : [down])]) : a;
  const chords = tidy(heard.map((c) => ({ beat: Math.round(beatAt(beats, c.time) * 2) / 2, name: c.name })));
  return {
    bpm, beats, beatsPerBar, tuning, key: r.key, capo: r.capo >= 0 && r.capo <= 12 ? r.capo : 0,
    firstBeat: alignBar(chords.map((c) => c.beat), beatsPerBar, down === undefined ? 0 : Math.round(beatAt(beats, down))),
    chords,
  };
}

/** 归位后撞在一起的留后一个，没变的不重复写 */
const tidy = (chords: Score["chords"]) => chords.filter((c, i) => c.beat !== chords[i + 1]?.beat).filter((c, i, all) => i === 0 || c.name !== all[i - 1].name);

/** 和弦多半在第 1 拍换。换和弦明显集中在别的拍上，就是强拍找错了，把小节线挪过去 */
export function alignBar(changes: number[], beatsPerBar: number, firstBeat: number): number {
  const count = Array<number>(beatsPerBar).fill(0);
  for (const b of changes) if (Number.isInteger(b)) count[(((b - firstBeat) % beatsPerBar) + beatsPerBar) % beatsPerBar]++;
  const best = count.indexOf(Math.max(...count));
  return changes.length >= 4 && count[best] >= 2 * count[0] + 2 ? firstBeat + best : firstBeat;
}

export interface Segment { index: number; start: number; end: number; first: number; last: number }
/** 按起音切段：每段不超过 14 秒、60 个起音，切在音最疏的地方。只重扒几小节时用 from、to 圈出起音 */
export function segments(a: Analysis, from = 0, to = a.onsets.length): Segment[] {
  const out: Segment[] = [];
  for (let first = from; first < to;) {
    let last = first;
    while (last + 1 < to && a.onsets[last + 1].time - a.onsets[first].time < 14 && last + 1 - first < 60) last++;
    if (last + 1 < to) {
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

/** 画面在一段里均匀地取，才跟得上换把；每张落在某个起音之后一点点，这时左手已经按稳 */
export function frameTimes(a: Analysis, seg: Segment, count: number): number[] {
  const own = a.onsets.slice(seg.first, seg.last + 1), width = (own.at(-1)!.time - own[0].time) / count;
  const picked = Array.from({ length: count }, (_, i) => {
    const from = own[0].time + i * width, inside = own.filter((o) => o.time >= from && (o.time < from + width || i === count - 1));
    return inside.sort((x, y) => y.strength - x.strength)[0];
  });
  return [...new Set(picked.flatMap((o) => o ? [o.time + 0.05] : []))];
}

/** beats 用函数取：等模型回答的这段时间里，和弦任务可能已经把拍子改对了 */
export async function readSegment(ask: Ask, a: Analysis, beats: () => number[], seg: Segment, audio: string, frames: Frame[], signal?: AbortSignal, note = ""): Promise<Note[]> {
  const schema = obj({ notes: list(obj({
    onset: { ...int, description: "onset number from the table" }, midi: int,
    string: { ...int, description: "1 = high E, 6 = low E" },
    bend: { ...int, description: "semitones the string is bent up from midi: 1 half, 2 full, 3, 4; 0 if not bent" },
    tech: { ...list({ type: "string", enum: [...TECHNIQUES] }), description: "how the note is played; empty for a plainly picked note" }, sure: { ...num, description: "0 to 1: how sure you are of pitch and string" },
  })),
    readNotation: { type: "boolean", description: "true if the strings were read from tablature shown on screen" },
    hands: list(obj({ frame: { ...int, description: "frame number" }, fret: { ...int, description: "fret under the index finger, capo not subtracted" } })),
  });
  const table = a.onsets.slice(seg.first, seg.last + 1).map((o, i) => `${seg.first + i} | ${(o.time - seg.start).toFixed(2)} | ${o.strength} | ${o.pitches.map((p) => `${noteName(p.midi)}(${p.midi}):${p.weight}`).join(" ")}${o.glides ? ` | ${o.glides.map((g) => `${noteName(g.midi)}${g.by > 0 ? "+" : ""}${g.by}/${g.over}s`).join(" ")}` : ""}`).join("\n");
  const input: Input[] = [
    { type: "text", text: `Write the guitar part of this clip as tablature.

Signal analysis found these onsets. Columns: onset number | seconds in clip | strength | candidate pitches with weight | pitch movement after the onset, only where some was measured.
${table}

The onset times are accurate. The candidates are not: they include overtones (often one or two octaves above the real note), strings still ringing from earlier onsets, and other instruments. A real note may be missing. Listen to the clip to decide what the guitar newly plays at each onset. A picked arpeggio usually has one new note per onset; a strum has several. Leave out onsets the guitar does not play, and do not repeat a note that is only ringing on.

Say how each note is played, because the tab must show it. "midi" is always the fretted pitch before any bend. bend: pushed up to a higher pitch on the same string; give the semitones and do not list the reached pitch as another note. release: the bend comes back down. vibrato: the held pitch wavers. slide: the finger slides into the next note on the same string. slide_in, slide_out: a short slide from or to nowhere. legato: a hammer-on or pull-off into the next note on the same string, so that next onset has no pick attack. dead: muted, no pitch. palm: palm mute. harmonic: natural or pinch harmonic. The movement column is measured, in semitones over seconds: a smooth rise of 1 to 2 is usually a bend, a move that lands on the next note a slide. It can also come from another instrument, so confirm by ear, and leave tech empty when you do not hear one.

Only report notes supported by the supplied clip. Do not complete a pattern from memory. If there is no identifiable guitar, return an empty notes array. A cover photo or chord label is not evidence of exact fingering. Set readNotation only for legible tablature aligned with this clip.

Choose strings the way a guitarist would: follow the visible left hand in the frames when it is clear, otherwise mark inferred fingerings with sure below 0.6.

In "hands", give the fret of the index finger for every frame where the fretting hand and neck are clear. Count from the nut using the inlays (usually frets 1 or 3, 5, 7, 9, 12, 15, 17); the index finger is the finger nearest the nut. Skip frames you cannot read.

Use a low "sure" when you are guessing.${note}` },
    { type: "localAudio", path: audio },
    ...frames.flatMap((f, i): Input[] => [{ type: "text", text: `Frame ${i} at ${(f.time - seg.start).toFixed(2)}s in clip:` }, { type: "localImage", path: f.path }]),
  ];
  const { notes, hands, readNotation } = await ask<{ notes: { onset: number; midi: number; string: number; sure: number; bend?: number; tech?: string[] }[]; hands?: { frame: number; fret: number }[]; readNotation?: boolean }>({ system: "You are an expert guitar transcriber. Answer from the attached audio, frames and onset table.", input, schema, signal });
  const positions = (hands ?? []).flatMap((h) => frames[h.frame] && h.fret >= 0 && h.fret <= 20 ? [{ time: frames[h.frame].time, fret: h.fret }] : []);
  const visibleTab = readNotation && frames.length > 0;
  const heard = notes.flatMap((n): Note[] => {
    if (n.onset < seg.first || n.onset > seg.last || !Number.isInteger(n.midi)) return [];
    // 这时还不知道调弦，低到 C2 都先收下，等和弦任务定了再换弦
    if (n.midi < 36 || n.midi > 88) return [];
    const string = n.string >= 1 && n.string <= 6 ? n.string : placeOn({ tuning: STANDARD, capo: 0 }, n.midi, 0) ?? 6;
    const { time } = a.onsets[n.onset];
    return [{ id: nextId(), time, beat: snap(beatAt(beats(), time)), string, midi: n.midi, sure: Math.max(0, Math.min(visibleTab || positions.some(p => Math.abs(p.time - time) <= 2) ? 1 : .59, n.sure)), ...played(n) }];
  });
  if (visibleTab) return heard;
  return finger(heard, positions, STANDARD);
}
