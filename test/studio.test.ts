import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Analysis } from "../src/audio.js";
import type { Ask, AskOptions } from "../src/codex.js";
import { Studio, type Tools } from "../src/studio.js";

const analysis: Analysis = { duration: 40, bpm: 120, beats: Array.from({ length: 80 }, (_, i) => i / 2), onsets: Array.from({ length: 80 }, (_, i) => ({ time: i / 2, strength: 0.5, pitches: [{ midi: 60, weight: 1 }] })) };
const kind = (o: AskOptions) => { const p = (o.schema as any).properties; return p.reply ? "chat" : p.capo ? "chords" : "tab"; };
const firstOnset = (o: AskOptions) => Number(/\n(\d+) \| /.exec((o.input[0] as any).text)![1]);
const harmony = { bpm: 120, beatsPerBar: 4, firstDownbeat: 0, key: "C major", capo: 0, tuning: [64, 59, 55, 50, 45, 40], chords: [{ onset: 0, name: "C" }, { onset: 4, name: "G" }] };

function setup(t: TestContext, answer: (o: AskOptions) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), "komo-")), source = join(dir, "in.mp4");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(source, "x");
  const tools: Tools = {
    ask: (async (o: AskOptions) => answer(o)) as Ask, analyze: async () => analysis,
    media: { download: async (_u, d) => { writeFileSync(join(d, "video.mp4"), "x"); return "标题"; }, importFile: async (_p, d) => { writeFileSync(join(d, "video.mp4"), "x"); }, cutAudio: async () => "", grabFrames: async () => [] },
  };
  const open = () => new Studio(join(dir, "songs"), tools);
  return { studio: open(), open, source };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail("等不到"); };
const note = (o: AskOptions) => ({ notes: [{ onset: firstOnset(o), midi: 60, string: 2, sure: 0.9 }] });

test("和弦、六线谱、聊天同时跑，谁也不等谁", async (t) => {
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { studio, source } = setup(t, async (o) => { started.push(kind(o)); if (kind(o) === "chat") return { reply: "好", edits: [], loop: null }; await gate; return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source });
  await until(() => started.includes("chords") && started.filter((k) => k === "tab").length >= 2);
  await studio.say(id, "你好");
  assert.equal(studio.get(id)!.chat.at(-1)!.text, "好");
  assert.equal(studio.get(id)!.tab.state, "running");
  release();
  await until(() => studio.get(id)!.tab.state === "done" && studio.get(id)!.chords.state === "done");
  assert.equal(studio.get(id)!.score!.chords.length, 2);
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

test("聊天能改谱，撤销只还原改过的小节", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : kind(o) === "tab" ? note(o)
    : { reply: "改了", edits: [{ bar: 1, notes: [{ beat: 1, string: 5, fret: 3 }], chords: null }], loop: { from: 1, to: 2 } });
  const id = studio.add({ path: source });
  await until(() => studio.get(id)!.tab.state === "done" && studio.get(id)!.chords.state === "done");
  const before = studio.get(id)!.score!.notes;
  let loop; studio.on("loop", (_id, b) => { loop = b; });
  await studio.say(id, "简单点");
  assert.deepEqual(studio.get(id)!.chat.at(-1)!.edited, [1]); assert.deepEqual(loop, { from: 1, to: 2 });
  assert.equal(studio.get(id)!.score!.notes[0].midi, 48);
  studio.undoEdit(id);
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  studio.editNote(id, before[0].id, { fret: 3 });
  assert.equal(studio.get(id)!.score!.notes[0].midi, 62);
  studio.editNote(id, before[0].id, null);
  assert.equal(studio.get(id)!.score!.notes.length, before.length - 1);
});

test("模型给了按不出的改动：谱不变，并告诉用户", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : kind(o) === "tab" ? note(o) : { reply: "改了", edits: [{ bar: 1, notes: [{ beat: 1, string: 9, fret: 3 }], chords: null }], loop: null });
  const id = studio.add({ path: source });
  await until(() => studio.get(id)!.tab.state === "done" && studio.get(id)!.chords.state === "done");
  const before = studio.get(id)!.score;
  await studio.say(id, "改");
  assert.deepEqual(studio.get(id)!.score, before);
  assert.match(studio.get(id)!.chat.at(-1)!.text, /没有改成/);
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
