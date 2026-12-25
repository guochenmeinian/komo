/** 曲库和任务。一首歌一个文件夹：song.json、video.mp4。扒和弦、扒六线谱、聊天各跑各的。 */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { analyze, decode, type Analysis } from "./audio.js";
import { chat, type Message } from "./chat.js";
import type { Ask } from "./codex.js";
import * as media from "./media.js";
import { applyEdits, barOf, barStart, fretOf, lastBar, MAX_FRET, rebeat, settle, STANDARD, timeAt, toText, type BarEdit, type Chord, type Note, type Score } from "./score.js";
import { findHarmony, readSegment, segments, type Frame } from "./transcribe.js";

type State = "waiting" | "running" | "done" | "error";
export interface Job { state: State; progress?: number; error?: string }
export interface Song {
  id: string; title: string; createdAt: number;
  source: { kind: "youtube"; url: string } | { kind: "file"; path: string };
  video: Job; chords: Job; tab: Job;
  duration?: number;
  score?: Score;
  /** 已经扒完的段，重试时只补没完成的 */
  segmentsDone: number[];
  canUndo?: boolean;
  chat: Message[];
}
export interface Tools { ask: Ask; media: Pick<typeof media, "download" | "importFile" | "cutAudio" | "grabFrames">; analyze: (video: string, signal: AbortSignal) => Promise<Analysis> }

interface Undo { inside: (x: { beat: number }) => boolean; notes: Note[]; chords: Chord[] }

const PARALLEL = 4;
const FRAMES = 8;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const isAbort = (e: unknown) => e instanceof Error && (e.name === "AbortError" || (e as NodeJS.ErrnoException).code === "ABORT_ERR");

export class Studio extends EventEmitter {
  private readonly songs = new Map<string, Song>();
  private readonly undo = new Map<string, Undo[]>();
  private readonly running = new Map<string, AbortController>();
  private readonly talking = new Map<string, AbortController>();
  readonly drafts = new Map<string, string>();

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
      .map(({ id, title, createdAt, duration, video, chords, tab }) => ({ id, title, createdAt, duration, busy: [video, chords, tab].some((j) => j.state === "running"), failed: [video, chords, tab].some((j) => j.state === "error") }));
  }
  view(id: string) {
    const song = this.songs.get(id);
    return song && { ...song, hasVideo: song.video.state === "done", talking: this.talking.has(id), draft: this.drafts.get(id) ?? "" };
  }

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

  add(input: { url: string } | { path: string }): string {
    let source: Song["source"], title: string;
    if ("url" in input) {
      const url = media.youtubeUrl(input.url);
      if (!url) throw new Error("请贴一个 YouTube 视频链接");
      const same = [...this.songs.values()].find((s) => s.source.kind === "youtube" && s.source.url === url);
      if (same) return same.id;
      source = { kind: "youtube", url }; title = "正在读取视频…";
    } else {
      if (!media.VIDEO_EXTENSIONS.includes(extname(input.path).slice(1).toLowerCase())) throw new Error("只支持视频文件（mp4、mov、mkv、webm 等）");
      source = { kind: "file", path: input.path }; title = basename(input.path, extname(input.path));
    }
    const song: Song = { id: randomUUID().slice(0, 8), title, createdAt: Date.now(), source, video: { state: "waiting" }, chords: { state: "waiting" }, tab: { state: "waiting" }, segmentsDone: [], chat: [] };
    mkdirSync(join(this.dir, song.id), { recursive: true });
    this.songs.set(song.id, song);
    this.save(song);
    void this.process(song);
    return song.id;
  }

  retry(id: string) { const song = this.need(id); if (!this.running.has(id)) void this.process(song); }

  /** 停掉任务并从曲库移除，返回文件夹，由调用方放进废纸篓 */
  remove(id: string): string {
    const dir = join(this.dir, this.need(id).id);
    this.running.get(id)?.abort(); this.talking.get(id)?.abort();
    this.songs.delete(id); this.undo.delete(id); this.drafts.delete(id);
    this.emit("change", id);
    return dir;
  }

  private async job(song: Song, name: "video" | "chords" | "tab", work: (job: Job) => Promise<void>, signal: AbortSignal) {
    const job = song[name] = { state: "running" } as Job;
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
          const title = await this.tools.media.download(song.source.url, dir, (p) => { if (p - shown >= 3) { shown = job.progress = p; this.save(song); } }, signal);
          if (title) song.title = title;
        }, signal);
        if (!ok) { if (song.title === "正在读取视频…") song.title = "YouTube 视频"; for (const n of ["chords", "tab"] as const) song[n] = { state: "waiting" }; this.save(song); return; }
      } else song.video = { state: "done" };
      mkdirSync(temp, { recursive: true });
      const wantChords = song.chords.state !== "done", wantTab = song.tab.state !== "done";
      if (wantChords) song.chords = { state: "running" };
      if (wantTab) song.tab = { state: "running" };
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
    const worker = async () => {
      for (let seg = queue.shift(); seg; seg = queue.shift()) {
        try {
          const audio = join(temp, `s${seg.index}.wav`);
          // 画面取在最响的几个起音之后一点点，这时左手已经按稳
          const loud = a.onsets.slice(seg.first, seg.last + 1).sort((x, y) => y.strength - x.strength).slice(0, FRAMES).map((o) => o.time + 0.05).sort((x, y) => x - y);
          const [, frames]: [unknown, Frame[]] = await Promise.all([this.tools.media.cutAudio(video, audio, seg.start, seg.end, signal), this.tools.media.grabFrames(video, temp, `s${seg.index}`, loud, signal)]);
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

  async say(id: string, text: string, bars?: { from: number; to: number }) {
    const song = this.need(id);
    if (!text.trim()) return;
    if (this.talking.has(id)) throw new Error("等这条回复完再发");
    const control = new AbortController(), history = [...song.chat];
    this.talking.set(id, control);
    song.chat.push({ role: "user", text: text.trim() });
    this.save(song);
    let clip: string | undefined;
    try {
      const { score } = song;
      if (bars && score && song.video.state === "done") {
        const start = Math.max(0, timeAt(score.beats, barStart(score, bars.from))), end = Math.min(start + 60, timeAt(score.beats, barStart(score, bars.to + 1)));
        clip = this.path(id, "clip.wav");
        await this.tools.media.cutAudio(this.path(id, "video.mp4"), clip, start, end, control.signal);
      }
      const label = { waiting: "waiting", running: "still running", done: "done", error: "failed" };
      const r = await chat(this.tools.ask, {
        title: song.title, score, history, text, bars, clip, signal: control.signal,
        status: `video ${label[song.video.state]}, chords ${label[song.chords.state]}, tab ${label[song.tab.state]}`,
        onText: (t) => { this.drafts.set(id, t); this.emit("draft", id, t); },
      });
      const reply: Message = { role: "assistant", text: r.reply };
      if (r.edits.length) {
        try { this.edit(id, r.edits); reply.edited = [...new Set(r.edits.map((e) => e.bar))]; }
        catch (e) { reply.text += `\n\n（没有改成：${message(e)}）`; }
      }
      song.chat.push(reply);
      if (r.loop && song.score && r.loop.from >= 1 && r.loop.to >= r.loop.from && r.loop.from <= lastBar(song.score)) this.emit("loop", id, { from: r.loop.from, to: Math.min(r.loop.to, lastBar(song.score)) });
    } catch (e) {
      song.chat.push({ role: "assistant", text: isAbort(e) ? "已停止" : message(e), error: true });
    } finally {
      if (clip) rmSync(clip, { force: true });
      this.talking.delete(id); this.drafts.delete(id);
      this.save(song);
    }
  }
  stopTalking(id: string) { this.talking.get(id)?.abort(); }

  text(id: string) { const s = this.need(id); if (!s.score) throw new Error("谱还没有出来"); return toText(s.score, s.title); }
  close() { for (const c of [...this.running.values(), ...this.talking.values()]) c.abort(); }
}

export const analyzeVideo = async (video: string, signal: AbortSignal) => analyze(await decode(video, signal));
