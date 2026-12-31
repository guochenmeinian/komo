/** 曲库和任务。一首歌一个文件夹：song.json、video.mp4。和弦、六线谱各扒各的；助手通过 tools.ts 里的工具用它。 */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Analysis } from "./audio.js";
import type { Ask } from "./codex.js";
import * as media from "./media.js";
import { applyEdits, barOf, barStart, describe, fretOf, lastBar, MAX_FRET, rebeat, settle, STANDARD, timeAt, toText, type BarEdit, type Chord, type Note, type Score } from "./score.js";
import { searchVideos, type Wanted } from "./search.js";
import { findHarmony, frameTimes, readSegment, segments, type Frame, type Segment } from "./transcribe.js";

type State = "skipped" | "waiting" | "running" | "done" | "error";
export interface Job { state: State; progress?: number; total?: number; startedAt?: number; error?: string }
export interface Song {
  id: string; title: string; createdAt: number;
  source: { kind: "youtube"; url: string } | { kind: "file"; path: string };
  video: Job; chords: Job; tab: Job;
  duration?: number;
  staticImage?: boolean;
  audioOnly?: boolean;
  score?: Score;
  /** 已经扒完的段，重试时只补没完成的 */
  segmentsDone: number[];
  canUndo?: boolean;
  /** 在哪段对话里聊它 */
  sessionId?: string;
}
export interface Bars { from: number; to: number }
interface Playback { seconds: number; rate: number }
export interface Tools { ask: Ask; media: Partial<Pick<typeof media, "staticCover">> & Pick<typeof media, "download" | "importFile" | "search" | "cutAudio" | "grabFrames">; analyze: (video: string, signal: AbortSignal) => Promise<Analysis> }

interface Undo { inside: (x: { beat: number }) => boolean; notes: Note[]; chords: Chord[] }

const PARALLEL = 4;
const FRAMES = 10;
const LISTEN = "You listen to a short guitar recording and answer one question about it. Judge from what you hear; the transcription was made automatically and may be wrong. Name bars, beats, strings and frets where that helps. Say plainly when you cannot tell. Be brief.";
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const isAbort = (e: unknown) => e instanceof Error && (e.name === "AbortError" || (e as NodeJS.ErrnoException).code === "ABORT_ERR");

export class Studio extends EventEmitter {
  private readonly songs = new Map<string, Song>();
  private readonly undo = new Map<string, Undo[]>();
  private readonly running = new Map<string, AbortController>();
  private readonly checking = new Set<string>();
  /** 最近一首歌的音频分析，接连重扒几处时不用再算 */
  private heard?: { id: string; analysis: Analysis };
  private readonly listening = new Set<AbortController>();
  /** 每段对话右边现在开着哪首歌、选中了哪几小节，由界面告诉这里 */
  private readonly shown = new Map<string, { id: string; bars?: Bars; playback?: Playback }>();

  constructor(private readonly dir: string, private readonly tools: Tools) {
    super();
    mkdirSync(dir, { recursive: true });
    for (const id of readdirSync(dir)) {
      try {
        const song: Song = JSON.parse(readFileSync(join(dir, id, "song.json"), "utf8"));
        // 上次没跑完就退出了：标出来，由用户点重试
        for (const job of [song.video, song.chords, song.tab]) if (job.state === "running" || job.state === "waiting") Object.assign(job, { state: "error", error: "上次没有跑完" });
        song.canUndo = false;
        // 旧谱的音是逐个吸附的，打开时按拍重新对齐
        if (song.score) song.score = settle(song.score);
        this.songs.set(song.id, song);
      } catch { /* 不是歌的文件夹 */ }
    }
  }

  path(id: string, file: string) { return join(this.dir, this.need(id).id, file); }
  get(id: string) { return this.songs.get(id); }
  list() {
    return [...this.songs.values()].sort((a, b) => b.createdAt - a.createdAt)
      .map(({ id, title, createdAt, duration, sessionId, video, chords, tab, source }) => ({ id, title, createdAt, duration, sessionId, sourceKind: source.kind, playbackOnly: tab.state === "skipped" && chords.state === "skipped", busy: [video, chords, tab].some((j) => j.state === "running"), failed: [video, chords, tab].some((j) => j.state === "error") }));
  }
  view(id: string) {
    const song = this.songs.get(id);
    // Old scores predate the cover check. Annotate on first open, without
    // re-transcribing, modifying notes, or delaying playback.
    if (song?.duration && song.score && !song.audioOnly && song.staticImage == null && this.tools.media.staticCover &&
        !this.running.has(id) && !this.checking.has(id)) {
      this.checking.add(id);
      void this.tools.media.staticCover(this.path(id, "video.mp4"), song.duration).then(value => {
        if (this.songs.get(id) !== song || this.running.has(id)) return;
        song.staticImage = value;
        if (value) this.emit("change", id);
      }).catch(() => {});
    }
    return song && { ...song, hasVideo: song.video.state === "done" };
  }
  isBusy(id: string) { return this.running.has(id); }

  show(sessionId: string, id: string | null, bars?: Bars, playback?: Playback) {
    if (id && this.songs.has(id)) this.shown.set(sessionId, { id, bars, ...(playback && { playback }) }); else this.shown.delete(sessionId);
  }
  showing(sessionId: string) { const s = this.shown.get(sessionId); return s && this.songs.has(s.id) ? s : undefined; }

  private need(id: string): Song {
    const song = this.songs.get(id);
    if (!song) throw new Error("没有这首歌");
    return song;
  }
  private save(song: Song) {
    if (!this.songs.has(song.id)) return;
    const file = join(this.dir, song.id, "song.json");
    writeFileSync(file + ".tmp", JSON.stringify(song));
    renameSync(file + ".tmp", file);
    this.emit("change", song.id);
  }

  add(input: { url: string } | { path: string }, sessionId?: string): string {
    let source: Song["source"], title: string, audioOnly = false;
    if ("url" in input) {
      const url = media.youtubeUrl(input.url);
      if (!url) throw new Error("请贴一个 YouTube 视频链接");
      const same = [...this.songs.values()].find((s) => s.source.kind === "youtube" && s.source.url === url);
      if (same) {
        if (sessionId) this.show(sessionId, same.id);
        if ([same.video, same.chords, same.tab].some((j) => j.state === "error")) this.retry(same.id);
        return same.id;
      }
      source = { kind: "youtube", url }; title = "正在读取视频…";
    } else {
      const ext = extname(input.path).slice(1).toLowerCase();
      audioOnly = media.AUDIO_EXTENSIONS.includes(ext);
      if (!audioOnly && !media.VIDEO_EXTENSIONS.includes(ext)) throw new Error("请选择音频或视频文件");
      source = { kind: "file", path: input.path }; title = basename(input.path, extname(input.path));
    }
    const song: Song = { id: randomUUID().slice(0, 8), title, createdAt: Date.now(), source, ...(audioOnly && {audioOnly}), video: { state: "waiting" }, chords: { state: "waiting" }, tab: { state: "waiting" }, segmentsDone: [], ...(sessionId && { sessionId }) };
    mkdirSync(join(this.dir, song.id), { recursive: true });
    this.songs.set(song.id, song);
    if (sessionId) this.show(sessionId, song.id);
    this.save(song);
    void this.process(song);
    return song.id;
  }

  retry(id: string) { const song = this.need(id); if (!this.running.has(id)) void this.process(song); }

  /** 视频留着，和弦和六线谱从头再扒；手改过的内容会丢，由界面先问 */
  redo(id: string) {
    const song = this.need(id);
    if (song.staticImage && song.source.kind !== "file") throw new Error("静态封面无法核对指法，已保留原有内容");
    if (this.running.has(id) || song.video.state !== "done") return;
    song.chords = { state: "waiting" }; song.tab = { state: "waiting" }; song.segmentsDone = [];
    delete song.score; song.canUndo = false; this.undo.delete(id);
    void this.process(song);
  }

  /** 几种问法同时搜，有一种成了就行 */
  async search(wanted: Wanted, signal?: AbortSignal) {
    return searchVideos(wanted, (q, stop) => this.tools.media.search(q, stop), signal);
  }

  /** 停掉任务，歌留在曲库里，之后还能接着扒 */
  stop(id: string) {
    const control = this.running.get(this.need(id).id);
    control?.abort();
    return !!control;
  }

  /** 停掉任务并从曲库移除，返回文件夹，由调用方放进废纸篓 */
  remove(id: string): string {
    const dir = join(this.dir, this.need(id).id);
    this.running.get(id)?.abort();
    this.songs.delete(id); this.undo.delete(id);
    this.emit("change", id);
    return dir;
  }

  private async job(song: Song, name: "video" | "chords" | "tab", work: (job: Job) => Promise<void>, signal: AbortSignal) {
    const job = song[name] = { state: "running", startedAt: Date.now() } as Job;
    this.save(song);
    try { await work(job); song[name] = { state: "done" }; }
    catch (e) { song[name] = { state: "error", error: isAbort(e) || signal.aborted ? "已停止" : message(e) }; }
    this.save(song);
    return song[name].state === "done";
  }

  async process(song: Song): Promise<void> {
    const control = new AbortController(), { signal } = control, dir = join(this.dir, song.id), video = join(dir, "video.mp4"), temp = join(dir, "work");
    this.running.set(song.id, control);
    try {
      if (!existsSync(video)) {
        const ok = await this.job(song, "video", async (job) => {
          if (song.source.kind === "file") return this.tools.media.importFile(song.source.path, dir, signal);
          let shown = 0;
          const title = await this.tools.media.download(song.source.url, dir, (p) => { if (p - shown >= 3) { shown = job.progress = p; this.emit("change", song.id); } }, signal);
          if (title) song.title = title;
        }, signal);
        if (!ok) { if (song.title === "正在读取视频…") song.title = "YouTube 视频"; for (const n of ["chords", "tab"] as const) song[n] = { state: "waiting" }; this.save(song); return; }
      } else song.video = { state: "done" };
      const wantChords = song.chords.state !== "done", wantTab = !song.audioOnly && song.tab.state !== "done";
      if (song.audioOnly) song.tab = {state:"skipped"};
      if (wantChords) song.chords = { state: "running", startedAt: Date.now() };
      if (wantTab) song.tab = { state: "running", startedAt: Date.now() };
      this.save(song);
      let a: Analysis;
      try {
        a = await this.tools.analyze(video, signal);
        if (a.beats.length < 4 || !a.onsets.length) throw new Error("没有听到能扒的音乐");
      } catch (e) {
        for (const n of ["chords", "tab"] as const) if (song[n].state === "running") song[n] = { state: "error", error: signal.aborted ? "已停止" : message(e) };
        return;
      }
      song.duration = a.duration;
      if (!song.audioOnly && song.staticImage == null && this.tools.media.staticCover) {
        try {
          song.staticImage = await this.tools.media.staticCover(video, a.duration, signal);
        } catch {
          if (signal.aborted) {
            for (const job of [song.chords, song.tab]) if (job.state === "running") Object.assign(job, { state:"error", error:"已停止" });
            return;
          }
          // An unavailable decoder is not evidence of a static cover.
        }
      }
      if (song.staticImage && song.source.kind !== "file" && !song.score) {
        song.chords = { state: "skipped" };
        song.tab = { state: "skipped" };
        return;
      }
      const noFrames = song.audioOnly || song.staticImage;
      if (noFrames) song.tab = {state:song.score?.notes.length ? "done" : "skipped"};
      mkdirSync(temp, { recursive: true });
      song.score ??= { bpm: a.bpm, beats: a.beats, beatsPerBar: 4, firstBeat: 0, key: "", capo: 0, tuning: STANDARD, chords: [], notes: [] };
      await Promise.all([
        wantChords && this.job(song, "chords", async () => {
          const audio = join(temp, "full.wav"), step = a.duration / 7;
          const [, frames] = await Promise.all([this.tools.media.cutAudio(video, audio, undefined, undefined, signal),
            noFrames ? [] : this.tools.media.grabFrames(video, temp, "all", Array.from({ length: 6 }, (_, i) => step * (i + 1)), signal)]);
          const harmony = await findHarmony(this.tools.ask, a, audio, frames, signal);
          song.score = settle({ ...rebeat(song.score!, harmony.beats), ...harmony });
          // 小节变了，之前记下的撤销范围对不上了
          this.undo.delete(song.id); song.canUndo = false;
        }, signal),
        wantTab && !noFrames && this.job(song, "tab", (job) => this.tab(song, job, a, video, temp, signal), signal),
      ]);
      rmSync(temp, { recursive: true, force: true });
    } finally {
      if (this.running.get(song.id) === control) this.running.delete(song.id);
      this.save(song);
    }
  }

  private async tab(song: Song, job: Job, a: Analysis, video: string, temp: string, signal: AbortSignal) {
    const all = segments(a), queue = all.filter((s) => !song.segmentsDone.includes(s.index)), failures: string[] = [];
    job.total = all.length;
    job.progress = Math.round(100 * song.segmentsDone.length / all.length);
    this.emit("change", song.id);
    const worker = async () => {
      for (let seg = queue.shift(); seg; seg = queue.shift()) {
        try {
          const audio = join(temp, `s${seg.index}.wav`);
          const [, frames]: [unknown, Frame[]] = await Promise.all([this.tools.media.cutAudio(video, audio, seg.start, seg.end, signal), this.tools.media.grabFrames(video, temp, `s${seg.index}`, frameTimes(a, seg, FRAMES), signal)]);
          const notes = await readSegment(this.tools.ask, a, () => song.score!.beats, seg, audio, frames, signal);
          song.score = settle({ ...song.score!, notes: [...song.score!.notes, ...notes] });
          song.segmentsDone.push(seg.index);
          job.progress = Math.round(100 * song.segmentsDone.length / all.length);
          this.save(song);
        } catch (e) {
          if (signal.aborted) throw e;
          failures.push(message(e));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
    if (failures.length) throw new Error(`${failures.length} 段没有扒出来：${failures[0]}`);
  }

  /** 改谱都走这里：记下改动范围原来的样子。撤销只还原这几小节，不碰同时扒出来的其他段 */
  private change(id: string, bars: number[], next: (s: Score) => Score) {
    const song = this.need(id), { score } = song;
    if (!score) throw new Error("谱还没有出来");
    const changed = next(score), ranges = [...new Set(bars)].map((b) => [barStart(score, b), barStart(score, b + 1)] as const);
    const inside = (x: { beat: number }) => ranges.some(([from, to]) => x.beat >= from - 1e-6 && x.beat < to - 1e-6);
    this.undo.set(id, [...this.undo.get(id) ?? [], { inside, notes: score.notes.filter(inside), chords: score.chords.filter(inside) }].slice(-50));
    song.score = changed; song.canUndo = true;
    this.save(song);
  }
  edit(id: string, edits: BarEdit[]) { this.change(id, edits.map((e) => e.bar), (s) => applyEdits(s, edits)); }

  /** 在谱面上直接改一个音；change 为 null 是删掉 */
  editNote(id: string, noteId: number, change: { fret?: number; string?: number } | null) {
    const score = this.need(id).score, note = score?.notes.find((n) => n.id === noteId);
    if (!score || !note) throw new Error("这个音已经不在了");
    let next: Note | undefined;
    if (change) {
      const string = change.string ?? note.string;
      if (!Number.isInteger(string) || string < 1 || string > 6) return;
      const midi = change.fret === undefined ? note.midi : score.tuning[string - 1] + score.capo + change.fret;
      next = { ...note, string, midi, sure: 1 };
      const fret = fretOf(score, next);
      if (!Number.isInteger(fret) || fret < 0 || fret > MAX_FRET) throw new Error(`${string} 弦弹不出这个音`);
      if (score.notes.some((n) => n.id !== noteId && n.beat === note.beat && n.string === string)) throw new Error(`${string} 弦这时已经有音了`);
    }
    this.change(id, [barOf(score, note.beat)], (s) => ({ ...s, notes: s.notes.flatMap((n) => n.id === noteId ? next ? [next] : [] : [n]) }));
  }
  undoEdit(id: string) {
    const song = this.need(id), last = this.undo.get(id)?.pop();
    if (!last || !song.score) return;
    const { score } = song, keep = (x: { beat: number }) => !last.inside(x);
    song.score = settle({ ...score, notes: [...score.notes.filter(keep), ...last.notes], chords: [...score.chords.filter(keep), ...last.chords] });
    song.canUndo = !!this.undo.get(id)?.length;
    this.save(song);
  }

  /** 等到这首歌扒完、失败或被删掉；signal 只是不再等，任务照跑 */
  settled(id: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => { this.off("change", check); signal?.removeEventListener("abort", abort); };
      const check = () => { if (!this.running.has(id)) { stop(); resolve(); } };
      const abort = () => { stop(); reject(new Error("已停止等待，扒谱还在后台继续")); };
      if (signal?.aborted) return abort();
      this.on("change", check); signal?.addEventListener("abort", abort, { once: true });
      check();
    });
  }

  private range(score: Score, bars: Bars): Bars {
    const last = lastBar(score), { from, to } = bars;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || from > last) throw new Error(`这首歌只有 1–${last} 小节`);
    return { from, to: Math.min(to, last) };
  }

  /**
   * 只重扒几小节：这几小节的音换成新听到的，别处不动，可以撤销。
   * hint 是用户说哪里不对，照着去听
   */
  async rehear(id: string, bars: Bars, hint?: string, signal?: AbortSignal): Promise<Bars> {
    const song = this.need(id), { score } = song;
    if (!score || song.video.state !== "done") throw new Error("谱还没有出来");
    if (song.staticImage || song.audioOnly) throw new Error("没有演奏画面，无法核对指法");
    if (this.running.has(id)) throw new Error("这首歌还在扒，扒完再重听");
    const range = this.range(score, { from: bars.from, to: Math.min(bars.to, Math.max(bars.from, lastBar(score))) }), start = timeAt(score.beats, barStart(score, range.from)), end = timeAt(score.beats, barStart(score, range.to + 1));
    const control = new AbortController(), abort = () => control.abort(), temp = this.path(id, `work-${randomUUID().slice(0, 8)}`), video = this.path(id, "video.mp4");
    signal?.addEventListener("abort", abort, { once: true });
    this.listening.add(control);
    try {
      signal?.throwIfAborted();
      if (this.heard?.id !== id) this.heard = { id, analysis: await this.tools.analyze(video, control.signal) };
      const a = this.heard.analysis, slack = 0.1 * 60 / score.bpm, first = a.onsets.findIndex((o) => o.time >= start - slack), after = a.onsets.findIndex((o) => o.time >= end - slack);
      if (first < 0 || after === first) throw new Error("这几小节没有听到起音");
      mkdirSync(temp, { recursive: true });
      // 每段只带自己那几小节的旧谱
      const about = (seg: Segment) => {
        const bars = Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i).filter((b) => timeAt(score.beats, barStart(score, b + 1)) > seg.start && timeAt(score.beats, barStart(score, b)) < seg.end), here = { from: bars[0] ?? range.from, to: bars.at(-1) ?? range.to };
        return `\n\nThis clip is bars ${here.from}-${here.to} of ${JSON.stringify(song.title)}, listened to again because the user doubts the first transcription. That transcription as "bar | beat:chord | beat:string/fret(techniques)":\n${describe(score, here)}${hint ? `\nThe user says: ${hint}` : ""}\nDecide afresh from the recording; keep what holds up.`;
      };
      const parts: Note[][] = [], queue = segments(a, first, after < 0 ? a.onsets.length : after);
      const hear = async (seg: Segment) => {
        const audio = join(temp, `s${seg.index}.wav`);
        const [, frames]: [unknown, Frame[]] = await Promise.all([this.tools.media.cutAudio(video, audio, seg.start, seg.end, control.signal), this.tools.media.grabFrames(video, temp, `s${seg.index}`, frameTimes(a, seg, FRAMES), control.signal)]);
        parts.push(await readSegment(this.tools.ask, a, () => song.score!.beats, seg, audio, frames, control.signal, about(seg)));
      };
      // 整首也一次听完；有一段失败就停下其余的，原来的谱不动
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => { for (let seg = queue.shift(); seg; seg = queue.shift()) await hear(seg); })).catch((e) => { queue.length = 0; control.abort(); throw e; });
      const notes = parts.flat();
      if (!notes.length) throw new Error("没有听出吉他音，原来的谱没有改");
      const inside = (s: Score, n: Note) => { const b = barOf(s, n.beat); return b >= range.from && b <= range.to; };
      this.change(id, Array.from({ length: range.to - range.from + 1 }, (_, i) => range.from + i), (s) => settle({ ...s, notes: [...s.notes.filter((n) => !inside(s, n)), ...notes] }));
      return range;
    } finally { rmSync(temp, { recursive: true, force: true }); this.listening.delete(control); signal?.removeEventListener("abort", abort); }
  }

  /** 让谱面循环几小节 */
  loop(id: string, bars: Bars, sessionId: string) {
    const { score } = this.need(id);
    if (!score) throw new Error("谱还没有出来");
    const range = this.range(score, bars);
    this.show(sessionId, id, range);
    this.emit("open", id, sessionId);
    this.emit("loop", id, range, sessionId);
    return range;
  }

  /** 把几小节原声剪给能听声音的模型，回答一个问题 */
  async listen(id: string, bars: Bars, question: string, signal?: AbortSignal): Promise<string> {
    const song = this.need(id), { score } = song;
    if (!score || song.video.state !== "done") throw new Error("谱还没有出来");
    const { from, to } = this.range(score, bars), start = Math.max(0, timeAt(score.beats, barStart(score, from))), end = timeAt(score.beats, barStart(score, to + 1));
    if (end - start > 60) {
      const answers:string[]=[];
      for (let first=from;first<=to;) {
        signal?.throwIfAborted();
        if (this.need(id).score!==score) throw Error("谱面已改变，请重新选择范围");
        const at=Math.max(0,timeAt(score.beats,barStart(score,first)));
        let last=first-1;
        while (last<to && timeAt(score.beats,barStart(score,last+2))-at<=60) last++;
        if (last<first) throw Error("单个小节超过 60 秒，请检查节拍");
        const answer=await this.listen(id,{from:first,to:last},question,signal);
        answers.push("小节 "+first+"–"+last+"："+answer);
        first=last+1;
      }
      return answers.join("\n");
    }
    const control = new AbortController(), clip = this.path(id, `clip-${randomUUID().slice(0, 8)}.wav`), abort = () => control.abort();
    signal?.addEventListener("abort", abort, { once: true });
    this.listening.add(control);
    try {
      signal?.throwIfAborted();
      await this.tools.media.cutAudio(this.path(id, "video.mp4"), clip, start, end, control.signal);
      const { answer } = await this.tools.ask<{ answer: string }>({
        system: LISTEN, schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false }, signal: control.signal,
        input: [{ type: "text", text: `Song: ${song.title}\n${score.bpm} BPM, ${score.beatsPerBar} beats per bar, key ${score.key || "unknown"}, capo ${score.capo}, tuning string 1-6 MIDI ${score.tuning}.\nThe audio is bars ${from}-${to}. Current transcription as "bar | beat:chord | beat:string/fret":\n${describe(score, { from, to })}\n\nQuestion: ${question}` }, { type: "localAudio", path: clip }],
      });
      return answer;
    } finally { rmSync(clip, { force: true }); this.listening.delete(control); signal?.removeEventListener("abort", abort); }
  }

  text(id: string) { const s = this.need(id); if (!s.score) throw new Error("谱还没有出来"); return toText(s.score, s.title); }
  close() { for (const c of [...this.running.values(), ...this.listening]) c.abort(); }
}
