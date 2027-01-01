/** 助手用的扒谱工具：交一个视频、看谱、改谱、循环、听原声。每个引擎都能用；谱面由界面画在对话旁边。 */
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "../tools/tool.js";
import { MAX_SECONDS, youtubeUrl } from "./media.js";
import { barOf, describe, lastBar, TECHNIQUES, type Score } from "./score.js";
import type { Song, Studio } from "./studio.js";

const STATE = { skipped: "skipped (no performance frames)", waiting: "waiting", running: "in progress", done: "done", error: "failed" };
const progress = (s: Song) => (["video", "chords", "tab"] as const).map((k) => `${k} ${STATE[s[k].state]}${s[k].state === "running" && s[k].progress ? ` ${Math.round(s[k].progress!)}%` : ""}${s[k].error ? ` (${s[k].error})` : ""}`).join(", ");
const facts = ({ score, staticImage, audioOnly }: Song) => audioOnly ? "audio only, harmony estimate, no fingering" : staticImage ? "static cover, no verified fingering; any existing tab is an unverified estimate" : score ? `${Math.round(score.bpm)} BPM, ${score.beatsPerBar} beats per bar, key ${score.key || "unknown"}, capo ${score.capo}, ${lastBar(score)} bars` : "no tab yet";
const head = (s: Song) => `song ${s.id}: ${JSON.stringify(s.title)}\n${facts(s)}\n${progress(s)}`;

/** 逐小节的和弦，免得模型只拿到调和速度就自己猜和弦 */
const chordLine = (s: Score) => {
  const bars = new Map<number, string[]>();
  for (const c of s.chords) { const b = barOf(s, c.beat); bars.set(b, [...bars.get(b) ?? [], c.name]); }
  return bars.size ? `chords by bar: ${[...bars].map(([b, names]) => `${b}: ${names.join(" ")}`).join(" | ")}` : "no chords found";
};

/** 放进每条消息的 <context>：对话旁边开着哪首歌、选中了哪几小节 */
export function openSong(studio: Studio, sessionId: string) {
  const at = studio.showing(sessionId), song = at && studio.get(at.id);
  if (!song) return;
  return { id:song.id, title:song.title, facts:facts(song), progress:progress(song),
    playback:at.playback, selection:at.bars };

}

/** 谁在等扒谱的结果。用户这时又说了话，就别再等：先让助手听见，扒谱在后台照跑 */
const waiting = new WeakMap<Studio, Map<string, Set<AbortController>>>();
const waitersOf = (studio: Studio, sessionId: string) => {
  let all = waiting.get(studio);
  if (!all) waiting.set(studio, all = new Map());
  let mine = all.get(sessionId);
  if (!mine) all.set(sessionId, mine = new Set());
  return mine;
};
export function stopWaiting(studio: Studio, sessionId: string) { for (const w of waitersOf(studio, sessionId)) w.abort(); }

/** 等到扒完；用户插话时提前回来，返回 false。整轮被停掉就照常抛错 */
async function finished(studio: Studio, song: string, sessionId: string, signal?: AbortSignal): Promise<boolean> {
  const heard = new AbortController(), waiters = waitersOf(studio, sessionId);
  waiters.add(heard);
  try {
    await studio.settled(song, signal ? AbortSignal.any([signal, heard.signal]) : heard.signal);
    return true;
  } catch (error) {
    if (heard.signal.aborted && !signal?.aborted) return false;
    throw error;
  } finally { waiters.delete(heard); }
}

const minutes = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

const id = Type.Optional(Type.String({ description: "Song id; default is the open song" }));
const bar = (description: string) => Type.Integer({ minimum: 0, description });

export function songTools({ studio, sessionId }: { studio: Studio; sessionId: () => string }): ToolDef[] {
  const pick = (wanted?: string): Song => {
    const found = wanted || studio.showing(sessionId())?.id;
    const song = found && studio.get(found);
    if (!song) throw new Error(wanted ? `no song ${wanted}; song_list shows them all` : "no song is open; give an id from song_list");
    return song;
  };
  return [
    defineTool({
      name: "song_search", risk: "read",
      description: "Search YouTube video metadata by song, player or version, including chord tutorials when a score catalog only has links or the wrong part. Does not import or download videos. It searches several ways and puts the videos that suit transcription first; labels in brackets say what each title promises.",
      parameters: Type.Object({
        song: Type.Optional(Type.String({ description: "Song title only" })),
        artist: Type.Optional(Type.String({ description: "Player or band only" })),
        version: Type.Optional(Type.String({ description: "What kind of take they want, in one to three words: live, jam, solo, acoustic, fingerstyle, cover, lesson, a place or a year" })),
      }),
      run: async (wanted, ctx) => {
        if (!wanted.song?.trim() && !wanted.artist?.trim()) throw new Error("give song or artist");
        return (await studio.search(wanted, ctx.signal)).slice(0, 8).map((v) =>
          `${v.url} | ${v.duration ? minutes(v.duration) : "?"}${v.duration && v.duration > MAX_SECONDS ? " (too long)" : ""} | ${v.channel} | ${v.title}${v.views ? ` | ${v.views} views` : ""}${v.labels.length ? ` | [${v.labels.join(", ")}]` : ""}`).join("\n") || "(nothing found)";
      },
    }),
    defineTool({
      name: "song_transcribe",
      risk: ({ redo }) => redo ? "destructive" : "write",
      description: "Transcribe a supplied local audio file (MP3, M4A, WAV, FLAC, AAC, OGG) into harmony only, or a guitar performance video into chords and tab. The tab opens next to the chat and fills in while this runs; the result comes back when it is finished, usually in one to two minutes. source is a YouTube link or an absolute local media path, at most 12 minutes long. A video already in the library is reused, and parts that failed are tried again. redo true throws away the current tab of an existing song, hand edits included, and starts over: only when the user asks for that.",
      parameters: Type.Object({
        source: Type.Optional(Type.String({ description: "YouTube link or absolute local media path" })),
        song: Type.Optional(Type.String({ description: "Id of an existing song, instead of source, to retry or redo it" })),
        redo: Type.Optional(Type.Boolean()),
      }),
      run: async ({ source, song, redo }, ctx) => {
        let target: string;
        if (source) {
          const url = youtubeUrl(source);
          if (!url && /^https?:/i.test(source)) throw new Error("only a link to one YouTube video or a local media file works; use song_search to find the video");
          target = studio.add(url ? { url } : { path: resolve(source.replace(/^~(?=\/)/, homedir())) }, sessionId());
        } else target = pick(song).id;
        if (redo) studio.redo(target);
        else if (!source && !studio.isBusy(target)) {
          const s = studio.get(target)!;
          if ([s.video, s.chords, s.tab].some((j) => j.state !== "done" && j.state !== "skipped")) studio.retry(target);
        }
        if (studio.showing(sessionId())?.id !== target) studio.show(sessionId(), target);
        studio.emit("open", target, sessionId());
        const all = await finished(studio, target, sessionId(), ctx.signal), done = studio.get(target);
        if (!done) throw new Error("the user deleted this song");
        if (!all) return `${head(done)}\nStill running in the background, and the tab keeps filling in by itself. You stopped waiting because the user just wrote something: answer that now. If they meant another video, stop this one with song_stop and find the right one.`;
        if (done.tab.state === "skipped" && done.chords.state === "done" && done.score) {
          return head(done)+"\n"+chordLine(done.score)+"\nHarmony only. Use score_to_chart with the song id for a playable chart.";
        }
        if (done.tab.state === "skipped" && done.chords.state === "error") throw Error(progress(done));
        if (done.tab.state === "skipped") return head(done) + "\nPlayback only. Ask for a performance video with a visible hand or readable tab. Do not invent fingering.";
        if (!done.score) throw new Error(progress(done));
        return `${head(done)}\n${chordLine(done.score)}\nUse song_read for the notes.`;
      },
    }),
    defineTool({
      name: "song_stop", risk: "write",
      description: "Stop a transcription that is still running, for example because it is the wrong video. What is done so far stays in the library and song_transcribe can continue it.",
      parameters: Type.Object({ song: id }),
      run: ({ song }) => { const s = pick(song); return studio.stop(s.id) ? `stopped ${s.id}` : `${s.id} was not running`; },
    }),
    defineTool({
      name: "song_list", risk: "read",
      description: "List the songs in the user's tab library, newest first.",
      parameters: Type.Object({}),
      run: () => studio.list().map((s) => `${s.id} ${JSON.stringify(s.title)} ${new Date(s.createdAt).toLocaleDateString("sv-SE")}${s.busy ? " in progress" : s.failed ? " unfinished" : ""}`).join("\n") || "(no songs yet)",
    }),
    defineTool({
      name: "song_read", risk: "read",
      description: 'Read a song\'s chords and tab, one bar per line as "bar | beat:chord | beat:string/fret(techniques)". Beats count from 1 and may be fractional, string 1 is the thinnest, frets count from the capo, bend2 is a full-step bend from that fret, ? marks an uncertain note. Read before you say anything about what is played.',
      parameters: Type.Object({ song: id, from_bar: Type.Optional(bar("First bar, default the beginning")), to_bar: Type.Optional(bar("Last bar, default the end")) }),
      run: ({ song, from_bar, to_bar }) => {
        const s = pick(song);
        if (!s.score) throw new Error(`no tab yet: ${progress(s)}`);
        return `${head(s)}\n\n${describe(s.score, { from: from_bar ?? 0, to: to_bar ?? Infinity }) || "(no notes in these bars)"}`;
      },
    }),
    defineTool({
      name: "song_edit", risk: "write",
      description: "Change bars of a tab when the user asks for a change, such as an easier fingering or a corrected chord. Each edit replaces all notes, or all chords, of one bar, so include the ones that stay, with their techniques, and leave out the part you do not touch. All edits of one call are undone together by undo true, which takes back the last change.",
      parameters: Type.Object({
        song: id,
        edits: Type.Optional(Type.Array(Type.Object({
          bar: bar("Bar number"),
          notes: Type.Optional(Type.Array(Type.Object({ beat: Type.Number(), string: Type.Integer({ minimum: 1, maximum: 6 }), fret: Type.Integer({ minimum: 0, maximum: 22 }), bend: Type.Optional(Type.Integer({ minimum: 1, maximum: 4, description: "Semitones bent up from this fret" })), tech: Type.Optional(Type.Array(Type.Union(TECHNIQUES.map((x) => Type.Literal(x))))) }))),
          chords: Type.Optional(Type.Array(Type.Object({ beat: Type.Number(), name: Type.String() }))),
        }))),
        undo: Type.Optional(Type.Boolean()),
      }),
      run: ({ song, edits, undo }) => {
        const s = pick(song);
        if (undo) {
          if (!s.canUndo) throw new Error("nothing to undo");
          studio.undoEdit(s.id);
          return "undone";
        }
        if (!edits?.length) throw new Error("edits is required");
        studio.edit(s.id, edits.map((e) => ({ bar: e.bar, notes: e.notes ?? null, chords: e.chords ?? null })));
        const now = studio.get(s.id)!.score!;
        return `changed; these bars are now:\n${edits.map((e) => describe(now, { from: e.bar, to: e.bar }) || `${e.bar} | |`).join("\n")}`;
      },
    }),
    defineTool({
      name: "song_rehear", risk: "write",
      description: "Listen to the recording again, a few bars or the whole song in one call, and replace their notes, rhythm and techniques (bends, slides, vibrato) with what is heard. Use it when the user selects bars and asks for them to be analysed again, or says the tab is wrong without giving the right notes; with no bars named, do the whole song. Everything outside these bars stays, and song_edit undo true takes it back. Takes about a minute.",
      parameters: Type.Object({ song: id, from_bar: Type.Optional(bar("First bar; leave out both for the whole song")), to_bar: Type.Optional(bar("Last bar")), hint: Type.Optional(Type.String({ description: "What the user says is wrong or heard there, in their words" })) }),
      run: async ({ song, from_bar, to_bar, hint }, ctx) => {
        const s = pick(song), old = s.score!, range = await studio.rehear(s.id, { from: from_bar ?? 0, to: to_bar ?? (from_bar ?? Infinity) }, hint, ctx.signal), before = describe(old, range);
        const long = range.to - range.from >= 16;
        return `bars ${range.from}-${range.to}${long ? "" : ` before:\n${before || "(no notes)"}\n\n`} now:\n${describe(studio.get(s.id)!.score!, range) || "(no notes)"}\nTell the user briefly what changed.`;
      },
    }),
    defineTool({
      name: "song_loop", risk: "read",
      description: "Play a few bars of the video over and over in the player next to the chat, for hearing or practising them.",
      parameters: Type.Object({ song: id, from_bar: bar("First bar"), to_bar: bar("Last bar") }),
      run: ({ song, from_bar, to_bar }) => {
        const s = pick(song);
        const { from, to } = studio.loop(s.id, { from: from_bar, to: to_bar }, sessionId());
        return `looping bars ${from}-${to}`;
      },
    }),
    defineTool({
      name: "song_listen", risk: "read",
      description: "Have the original recording of some bars listened to and one question about it answered: whether a note or chord in the tab is right, how it is played, the rhythm or tone. Use it when the user doubts the tab. Long ranges split into separate model calls of up to 60 seconds each. Prefer the smallest relevant range.",
      parameters: Type.Object({ song: id, from_bar: bar("First bar"), to_bar: bar("Last bar"), question: Type.String({ description: "In the user's language" }) }),
      run: ({ song, from_bar, to_bar, question }, ctx) => studio.listen(pick(song).id, { from: from_bar, to: to_bar }, question, ctx.signal),
    }),
  ];
}
