import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Analysis } from "../src/music/audio.js";
import type { Ask, AskOptions } from "../src/music/codex.js";
import { Studio, type Tools } from "../src/music/studio.js";
import { openSong, songTools, stopWaiting } from "../src/music/tools.js";
import { riskOf } from "../src/tools/permission.js";

const analysis: Analysis = { duration: 40, bpm: 120, beats: Array.from({ length: 80 }, (_, i) => i / 2), onsets: Array.from({ length: 80 }, (_, i) => ({ time: i / 2, strength: 0.5, pitches: [{ midi: 60, weight: 1 }] })) };
const kind = (o: AskOptions) => { const p = (o.schema as any).properties; return p.capo ? "chords" : "tab"; };
const firstOnset = (o: AskOptions) => Number(/\n(\d+) \| /.exec((o.input[0] as any).text)![1]);
const harmony = { bpm: 120, beatsPerBar: 4, firstDownbeat: 0, key: "C major", capo: 0, tuning: [64, 59, 55, 50, 45, 40], chords: [{ onset: 0, name: "C" }, { onset: 4, name: "G" }] };

function setup(t: TestContext, answer: (o: AskOptions) => unknown, staticCover?: Tools["media"]["staticCover"]) {
  const dir = mkdtempSync(join(tmpdir(), "komo-")), source = join(dir, "in.mp4");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(source, "x");
  const tools: Tools = {
    ask: (async (o: AskOptions) => answer(o)) as Ask, analyze: async () => analysis,
    media: { staticCover, download: async (_u, d) => { writeFileSync(join(d, "video.mp4"), "x"); return "标题"; }, importFile: async (_p, d) => { writeFileSync(join(d, "video.mp4"), "x"); }, cutAudio: async () => "", grabFrames: async () => [], search: async (q) => [{ url: "https://www.youtube.com/watch?v=82Bx4OfWQ_Q", title: q, channel: "John Mayer", duration: 462 }, { url: "https://www.youtube.com/watch?v=mtKIsvYbdDs", title: "课", channel: "J", duration: 836 }] },
  };
  const open = () => new Studio(join(dir, "songs"), tools);
  return { studio: open(), open, source };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail("等不到"); };
const note = (o: AskOptions) => ({ notes: [{ onset: firstOnset(o), midi: 60, string: 2, sure: 0.9 }] });

test("和弦、六线谱同时跑；等的人停下来，任务照跑", async (t) => {
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { studio, source } = setup(t, async (o) => { started.push(kind(o)); await gate; return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source });
  await until(() => started.includes("chords") && started.filter((k) => k === "tab").length >= 2);
  const stop = new AbortController(), waiting = studio.settled(id, stop.signal);
  stop.abort();
  await assert.rejects(waiting, /停止等待/);
  assert.equal(studio.get(id)!.tab.state, "running");
  release();
  await studio.settled(id);
  assert.equal(studio.get(id)!.tab.state, "done");
  assert.equal(studio.get(id)!.score!.chords.length, 2);
  assert.ok(studio.get(id)!.score!.notes.every(n => n.sure < .6));
});

test("一段失败不影响其他段，重试只补失败的那段，和弦不重跑", async (t) => {
  let broken = true;
  const calls: string[] = [];
  const { studio, open, source } = setup(t, (o) => { calls.push(kind(o)); if (kind(o) === "chords") return harmony; if (broken && firstOnset(o) === 0) throw new Error("断网"); return note(o); });
  const id = studio.add({ path: source });
  await until(() => studio.get(id)!.tab.state === "error" && !studio.list()[0].busy);
  const before = studio.get(id)!.score!.notes.length;
  assert.ok(before >= 1); assert.match(studio.get(id)!.tab.error!, /1 段.*断网/);
  broken = false; calls.length = 0;
  const again = open(); // 重开应用后也能接着补
  await until(() => !studio.list()[0].busy);
  again.retry(id);
  await until(() => again.get(id)!.tab.state === "done");
  assert.deepEqual(calls, ["tab"]);
  assert.equal(again.get(id)!.score!.notes.length, before + 1);
});

/** 像引擎那样调用一个工具 */
const caller = (studio: Studio, sessionId = "aaaaaaaa") => {
  const tools = songTools({ studio, sessionId: () => sessionId });
  return async (name: string, args: Record<string, unknown> = {}) => String(await tools.find((x) => x.name === name)!.run(args, { now: () => new Date() }));
};

test("助手的工具：扒完再答，看谱、改谱、撤销、循环都用当前这首", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const call = caller(studio), seen: unknown[] = [];
  studio.on("open", (...e) => seen.push(e)); studio.on("loop", (...e) => seen.push(e));
  const done = await call("song_transcribe", { source });
  const id = studio.list()[0].id;
  assert.match(done, new RegExp(`^song ${id}: "in"\n120 BPM.*key C major`)); assert.match(done, /tab done\nchords by bar: 1: C \| 2: G\n/);
  assert.deepEqual(seen, [[id, "aaaaaaaa"]]);
  const before = studio.get(id)!.score!.notes;
  assert.match(await call("song_edit", { edits: [{ bar: 1, notes: [{ beat: 1, string: 5, fret: 3 }] }] }), /\n1 \| .* \| 1:5\/3$/);
  assert.equal(studio.get(id)!.score!.notes[0].midi, 48);
  assert.equal((await call("song_read", { from_bar: 1, to_bar: 1 })).split("\n\n")[1].split("\n").length, 1);
  assert.equal(await call("song_loop", { from_bar: 1, to_bar: 999 }), `looping bars 1-21`);
  await call("song_edit", { undo: true });
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  await assert.rejects(call("song_edit", { edits: [{ bar: 1, notes: [{ beat: 1, string: 9, fret: 3 }] }] }), /按不出/);
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  await assert.rejects(caller(studio, "bbbbbbbb")("song_read"), /no song is open/);
  studio.editNote(id, before[0].id, { fret: 3 });
  assert.equal(studio.get(id)!.score!.notes[0].midi, 62);
  studio.editNote(id, before[0].id, null);
  assert.equal(studio.get(id)!.score!.notes.length, before.length - 1);
});

test("等扒谱时用户又说话：工具马上回来，任务照跑；说错了视频能停", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { studio, source } = setup(t, async (o) => { await gate; o.signal?.throwIfAborted(); return kind(o) === "chords" ? harmony : note(o); });
  const call = caller(studio), waiting = call("song_transcribe", { source });
  await until(() => studio.list()[0]?.busy);
  stopWaiting(studio, "bbbbbbbb"); // 别的对话插话不影响
  assert.equal(await Promise.race([waiting, new Promise((r) => setTimeout(() => r("还在等"), 30))]), "还在等");
  stopWaiting(studio, "aaaaaaaa");
  assert.match(await waiting, /Still running in the background/);
  const { id } = studio.list()[0];
  assert.equal(studio.isBusy(id), true);
  assert.equal(await call("song_stop"), `stopped ${id}`);
  release();
  await studio.settled(id);
  assert.equal(studio.get(id)!.tab.error, "已停止");
  assert.equal(await call("song_stop"), `${id} was not running`);
  assert.match(await call("song_transcribe", { source: "https://www.youtube.com/results?search_query=x" }).catch((e) => e.message), /song_search/);
  assert.equal(await call("song_search", { artist: "John Mayer", version: "jam" }), "https://www.youtube.com/watch?v=82Bx4OfWQ_Q | 7:42 | John Mayer | John Mayer jam | [jam]"); // 太长的不给
  await assert.rejects(call("song_search", { version: "jam" }), /song or artist/);
});

test("<context> 里写着开着的歌和选中的小节；重扒要先问", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  assert.match(openSong(studio, "aaaaaaaa")!, /tab done$/); // 加进来就算打开了
  assert.equal(openSong(studio, "bbbbbbbb"), undefined);
  studio.show("aaaaaaaa", id, { from: 2, to: 3 }, { seconds: 3.25, rate: 0.83 });
  assert.match(openSong(studio, "aaaaaaaa")!, /playhead 3\.25s, playback 83%/);
  assert.match(openSong(studio, "aaaaaaaa")!, new RegExp(`^open song: ${id} "in"; 120 BPM.*selected bars 2-3$`));
  studio.remove(id);
  assert.equal(openSong(studio, "aaaaaaaa"), undefined);
  const tool = songTools({ studio, sessionId: () => "aaaaaaaa" }).find((x) => x.name === "song_transcribe")!;
  assert.equal(riskOf(tool, { source: "x" }), "write"); assert.equal(riskOf(tool, { song: id, redo: true }), "destructive");
});

test("听原声：把选的几小节和问题交给模型，剪出来的声音用完就删", async (t) => {
  let asked: AskOptions | undefined;
  const { studio, source } = setup(t, (o) => { if ((o.schema as any).properties.answer) { asked = o; return { answer: "是 G" }; } return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source });
  await studio.settled(id);
  assert.equal(await studio.listen(id, { from: 2, to: 3 }, "低音是什么"), "是 G");
  assert.match((asked!.input[0] as any).text, /bars 2-3[\s\S]*低音是什么/); assert.equal(asked!.input[1].type, "localAudio");
  await assert.rejects(studio.listen(id, { from: 5, to: 2 }, "?"), /小节/);
});

test("只收 YouTube 和视频文件；同一个链接不重复建", (t) => {
  const { studio } = setup(t, () => { throw new Error("x"); });
  assert.throws(() => studio.add({ url: "https://bilibili.com/video/1" }), /YouTube/);
  assert.throws(() => studio.add({ path: "/a/b.mp3" }), /视频文件/);
  const id = studio.add({ url: "youtu.be/jNQXAC9IVRw" });
  assert.equal(studio.add({ url: "https://www.youtube.com/watch?v=jNQXAC9IVRw" }), id);
  const dir = studio.remove(id);
  assert.ok(existsSync(dir)); assert.equal(studio.list().length, 0);
});

test("重新扒谱：旧谱清掉、全部重跑", async (t) => {
  const calls: string[] = [];
  const { studio, source } = setup(t, (o) => { calls.push(kind(o)); return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source }), done = () => studio.get(id)!.tab.state === "done" && studio.get(id)!.chords.state === "done" && !studio.list()[0].busy;
  await until(done); await new Promise((r) => setTimeout(r, 20));
  const count = studio.get(id)!.score!.notes.length;
  calls.length = 0; studio.redo(id);
  await until(() => calls.length >= 3 && done());
  assert.ok(calls.includes("chords") && calls.includes("tab"));
  assert.equal(studio.get(id)!.score!.notes.length, count);
});

test("共享曲谱时会话选区独立，关闭后不再隐式操作上次的歌", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  studio.show("bbbbbbbb", id, { from: 4, to: 6 });
  assert.match(openSong(studio, "bbbbbbbb")!, /selected bars 4-6/);
  assert.doesNotMatch(openSong(studio, "aaaaaaaa")!, /selected bars/);
  assert.equal(studio.get(id)?.sessionId, "aaaaaaaa");
  studio.show("aaaaaaaa", null);
  await assert.rejects(caller(studio)("song_read"), /no song is open/);
  assert.match(await caller(studio, "bbbbbbbb")("song_read"), /tab done/);
});

test("打卡跨会话恢复，重复打卡更新位置不加天，清除后不再召回", async (t) => {
  const { studio, source, open } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  assert.throws(() => studio.practice(id, { from: 1, to: 999 }, 1, 3));
  assert.throws(() => studio.practice(id, { from: 1, to: 3 }, 2.01, 3));
  studio.practice(id, { from: 1, to: 3 }, 0.5, 3);
  studio.practice(id, { from: 5, to: 6 }, 0.83, 4);
  const restored = open();
  restored.show("bbbbbbbb", id);
  assert.match(openSong(restored, "bbbbbbbb")!, /bars 5-6, 0\.83x, this week 1\/4 days/);
  assert.match(await caller(restored, "cccccccc")("song_list"), /today logged/);
  restored.practice(id, null);
  assert.equal(open().view(id)?.practice, undefined);
});

test("设置目标独立保存，修改目标不新增打卡日期", async (t) => {
  const { studio, source, open } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source });
  await studio.settled(id);
  studio.setGoal(id, 5);
  assert.equal(open().get(id)?.weeklyGoal, 5);
  assert.equal(open().get(id)?.practice, undefined);
  studio.practice(id, { from: 1, to: 3 }, 0.5, 5);
  studio.setGoal(id, 4);
  const restored = open().view(id)!;
  assert.equal(restored.practice?.count, 1);
  assert.equal(restored.practice?.goal, 4);
  assert.throws(() => studio.setGoal(id, 0));
  assert.equal(studio.get(id)?.weeklyGoal, 4);
});


test("静态封面只播放，不请求模型；重开后保持跳过状态", async t => {
  let calls = 0;
  const { studio, open, source } = setup(t, () => { calls++; }, async () => true);
  const id = studio.add({ path: source });
  await studio.settled(id);
  const saved = open().view(id)!;
  assert.equal(calls, 0);
  assert.equal(saved.hasVideo, true);
  assert.equal(saved.staticImage, true);
  assert.equal(saved.score, undefined);
  assert.equal(saved.chords.state, "skipped");
  assert.equal(saved.tab.state, "skipped");
});

test("分段进度来自完成的段数", async t => {
  const { studio, source } = setup(t, o => kind(o) === "chords" ? harmony : note(o), async () => false);
  const totals = new Set<number>();
  studio.on("change", id => {
    const song = studio.get(id)!;
    const total = song.tab.total;
    if (!total) return;
    totals.add(total);
    assert.equal(song.tab.progress, Math.round(100 * song.segmentsDone.length / total));
  });
  const id = studio.add({ path: source });
  await studio.settled(id);
  assert.deepEqual([...totals], [studio.get(id)!.segmentsDone.length]);
  assert.equal(studio.get(id)!.tab.state, "done");
});
