/** 曲库和任务。一首歌一个文件夹：song.json、video.mp4。和弦、六线谱各扒各的；助手通过 tools.ts 里的工具用它。 */
import { checkedGoal, recordPractice, progress, type Practice } from "./practice.js";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { Analysis } from "./audio.js";
import type { Ask } from "./codex.js";
import * as media from "./media.js";
import { applyEdits, barOf, barStart, describe, fretOf, lastBar, MAX_FRET, rebeat, settle, STANDARD, timeAt, toText, type BarEdit, type Chord, type Note, type Score } from "./score.js";
import { searchVideos, type Wanted } from "./search.js";
import { findHarmony, frameTimes, readSegment, segments, type Frame } from "./transcribe.js";

type State = "skipped" | "waiting" | "running" | "done" | "error";
export interface Job { state: State; progress?: number; total?: number; startedAt?: number; error?: string }
export interface Song {
  id: string; title: string; createdAt: number;
  source: { kind: "youtube"; url: string } | { kind: "file"; path: string };
  video: Job; chords: Job; tab: Job;
  duration?: number;
  staticImage?: boolean;
  score?: Score;
  /** 已经扒完的段，重试时只补没完成的 */
  segmentsDone: number[];
  canUndo?: boolean;
  practice?: Practice;
  weeklyGoal?: number;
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
        this.songs.set(song.id, song);
      } catch { /* 不是歌的文件夹 */ }
    }
  }

  path(id: string, file: string) { return join(this.dir, this.need(id).id, file); }
  get(id: string) { return this.songs.get(id); }
  list() {
    return [...this.songs.values()].sort((a, b) => b.createdAt - a.createdAt)
      .map(({ id, title, createdAt, duration, sessionId, video, chords, tab, practice, source }) => ({ id, title, createdAt, duration, sessionId, sourceKind: source.kind, playbackOnly: tab.state === "skipped", practice: practice && progress(practice), busy: [video, chords, tab].some((j) => j.state === "running"), failed: [video, chords, tab].some((j) => j.state === "error") }));
  }
  view(id: string) {
    const song = this.songs.get(id);
    // Old scores predate the cover check. Annotate on first open, without
    // re-transcribing, modifying notes, or delaying playback.
    if (song?.duration && song.score && song.staticImage == null && this.tools.media.staticCover &&
        !this.running.has(id) && !this.checking.has(id)) {
      this.checking.add(id);
      void this.tools.media.staticCover(this.path(id, "video.mp4"), song.duration).then(value => {
        if (this.songs.get(id) !== song || this.running.has(id)) return;
        song.staticImage = value;
        if (value) this.emit("change", id);
      }).catch(() => {});
    }
    return song && { ...song, practice: song.practice && progress(song.practice), hasVideo: song.video.state === "done" };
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
    let source: Song["source"], title: string;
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
      if (!media.VIDEO_EXTENSIONS.includes(extname(input.path).slice(1).toLowerCase())) throw new Error("只支持视频文件（mp4、mov、mkv、webm 等）");
      source = { kind: "file", path: input.path }; title = basename(input.path, extname(input.path));
    }
    const song: Song = { id: randomUUID().slice(0, 8), title, createdAt: Date.now(), source, video: { state: "waiting" }, chords: { state: "waiting" }, tab: { state: "waiting" }, segmentsDone: [], ...(sessionId && { sessionId }) };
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
    if (song.staticImage) throw new Error("静态封面无法核对指法，已保留原有内容");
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
      const wantChords = song.chords.state !== "done", wantTab = song.tab.state !== "done";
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
      if (song.staticImage == null && this.tools.media.staticCover) {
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
      if (song.staticImage && !song.score) {
        song.chords = { state: "skipped" };
        song.tab = { state: "skipped" };
        return;
      }
      mkdirSync(temp, { recursive: true });
      song.score ??= { bpm: a.bpm, beats: a.beats, beatsPerBar: 4, firstBeat: 0, key: "", capo: 0, tuning: STANDARD, chords: [], notes: [] };
      await Promise.all([
        wantChords && this.job(song, "chords", async () => {
          const audio = join(temp, "full.wav"), step = a.duration / 7;
          const [, frames] = await Promise.all([this.tools.media.cutAudio(video, audio, undefined, undefined, signal),
            this.tools.media.grabFrames(video, temp, "all", Array.from({ length: 6 }, (_, i) => step * (i + 1)), signal)]);
          const harmony = await findHarmony(this.tools.ask, a, audio, frames, signal);
          song.score = settle({ ...rebeat(song.score!, harmony.beats), ...harmony });
          // 小节变了，之前记下的撤销范围对不上了
          this.undo.delete(song.id); song.canUndo = false;
        }, signal),
        wantTab && this.job(song, "tab", (job) => this.tab(song, job, a, video, temp, signal), signal),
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

  setGoal(id: string, value: unknown) {
    const song = this.need(id);
    song.weeklyGoal = checkedGoal(value);
    if (song.practice) song.practice.goal = song.weeklyGoal;
    this.save(song);
  }

  practice(id: string, bars: Bars | null, speed?: unknown, goal?: unknown) {
    const song = this.need(id);
    if (!bars) delete song.practice;
    else {
      if (!song.score) throw new Error("谱还没有出来");
      const range = this.range(song.score, bars);
      if (range.to !== bars.to) throw new Error("谱面已更新，请重新选择练习小节");
      song.practice = recordPractice(song.practice, range, speed, goal);
      song.weeklyGoal = song.practice.goal;
    }
    this.save(song);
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
    if (end - start > 60) throw new Error("一次最多听 60 秒，请少选几小节");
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
