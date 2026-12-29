import assert from "node:assert/strict";
import { test } from "node:test";
import { youtubeUrl } from "../src/music/media.js";
import { applyEdits, beatAt, describe, fretOf, rebeat, settle, snap, STANDARD, timeAt, toText, type Score } from "../src/music/score.js";

const score = (o: Partial<Score> = {}): Score => ({ bpm: 120, beats: Array.from({ length: 17 }, (_, i) => i / 2), beatsPerBar: 4, firstBeat: 0, key: "C major", capo: 0, tuning: STANDARD, chords: [], notes: [], ...o });

test("E4 在 3 弦是 9 品；夹上变调夹后品位跟着变，音高不变", () => {
  const n = { string: 3, midi: 64 };
  assert.equal(fretOf(score(), n), 9);
  assert.equal(fretOf(score({ capo: 2 }), n), 7);
});

test("变调夹让原来的弦弹不出来时换弦，并标成不确定", () => {
  const s = settle(score({ capo: 3, notes: [{ id: 1, beat: 0, string: 2, midi: 60, sure: 0.9 }] }));
  assert.equal(s.notes[0].string, 3);
  assert.equal(fretOf(s, s.notes[0]), 2);
  assert.ok(s.notes[0].sure < 0.6);
});

test("同一时刻两个音抢一根弦：把握小的换弦，重复的音只留一个", () => {
  const s = settle(score({ notes: [{ id: 1, beat: 1, string: 1, midi: 67, sure: 0.4 }, { id: 2, beat: 1, string: 1, midi: 64, sure: 0.9 }, { id: 3, beat: 1, string: 2, midi: 64, sure: 0.3 }] }));
  assert.deepEqual(s.notes.map((n) => [n.id, n.string, fretOf(s, n)]).sort(), [[1, 2, 8], [2, 1, 0]]);
});

test("拍和秒互相换算，速度变化时也对", () => {
  const beats = [0.5, 1, 1.5, 2.5];
  for (const t of [0.2, 0.75, 2, 3]) assert.ok(Math.abs(timeAt(beats, beatAt(beats, t)) - t) < 1e-9);
  assert.equal(beatAt(beats, 2), 2.5);
});

test("对齐到十六分或三连音", () => {
  assert.equal(snap(3.98), 4); assert.equal(snap(2.27), 2.25); assert.equal(snap(2.335), 2.333); assert.equal(snap(2.52), 2.5);
});

test("改一小节只动那一小节；按不出的品位整次拒绝", () => {
  const s = score({ notes: [{ id: 1, beat: 0, string: 1, midi: 64, sure: 1 }, { id: 2, beat: 4, string: 1, midi: 64, sure: 1 }] });
  const next = applyEdits(s, [{ bar: 2, notes: [{ beat: 2.5, string: 5, fret: 3 }], chords: [{ beat: 1, name: "C" }] }]);
  assert.deepEqual(next.notes.map((n) => [n.beat, n.string, n.midi]), [[0, 1, 64], [5.5, 5, 48]]);
  assert.deepEqual(next.chords, [{ beat: 4, name: "C" }]);
  assert.match(describe(next), /^2 \| 1:C \| 2.5:5\/3$/m);
  assert.throws(() => applyEdits(s, [{ bar: 1, notes: [{ beat: 1, string: 1, fret: 40 }], chords: null }]), /40 品/);
  assert.throws(() => applyEdits(s, [{ bar: 99, notes: [], chords: null }]), /99/);
});

test("文字谱六根弦对齐", () => {
  const text = toText(score({ chords: [{ beat: 0, name: "Am" }], notes: [{ id: 1, beat: 0, string: 5, midi: 45, sure: 1 }, { id: 2, beat: 1.5, string: 1, midi: 76, sure: 1 }] }), "x");
  const rows = text.split("\n").filter((l) => /^[A-G]#? ?\|/.test(l)).slice(0, 6);
  assert.equal(new Set(rows.map((r) => r.length)).size, 1);
  assert.ok(rows[4].startsWith("A |0--")); assert.ok(rows[0].includes("12-"));
});

test("只认 YouTube 的单个视频", () => {
  const want = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
  for (const u of [want, "youtu.be/jNQXAC9IVRw?t=3", "https://m.youtube.com/watch?v=jNQXAC9IVRw&list=PL1", "https://www.youtube.com/shorts/jNQXAC9IVRw"]) assert.equal(youtubeUrl(u), want);
  for (const u of ["https://bilibili.com/video/BV1", "https://youtube.com.evil.com/watch?v=jNQXAC9IVRw", "https://youtube.com/playlist?list=PL1", "--exec=ls", ""]) assert.equal(youtubeUrl(u), undefined);
});

test("速度改对之后，音按实际时间重新落拍；更早的音让小节号往前挪", () => {
  const s = score({ notes: [0, 1, 2, 9].map((i) => ({ id: i, beat: i, time: i / 2, string: 1, midi: 64, sure: 1 })) });
  const next = settle({ ...rebeat(s, Array.from({ length: 9 }, (_, i) => i)), firstBeat: 4 });
  assert.deepEqual(next.notes.map((n) => n.beat), [0, 0.5, 1, 4.5]);
  assert.equal(next.firstBeat, 4); // 第 0 小节装得下弱起
  assert.equal(settle({ ...next, firstBeat: 8 }).firstBeat, 4);
});

test("一拍只用一种格子，挨得近的音不挤到一起，先后不变", () => {
  const beats = Array.from({ length: 12 }, (_, i) => i / 2);
  const at = (...raw: number[]) => settle({ bpm: 120, beats, beatsPerBar: 4, firstBeat: 0, key: "", capo: 0, tuning: STANDARD, chords: [], notes: raw.map((b, i) => ({ id: i, time: b / 2, beat: b, string: 1, midi: 70 + i, sure: 1 })) }).notes.map((n) => n.beat);
  // 实录：第 3 拍四个音，原来吸附成 0、.5、.67、.75
  assert.deepEqual(at(2, 2.39, 2.59, 2.79), [2, 2.25, 2.5, 2.75]);
  assert.deepEqual(at(0.02, 0.36, 0.64), [0, 0.333, 0.667]);
  assert.deepEqual(at(0.01, 0.62), [0, 0.667]);
  assert.deepEqual(at(0, 0.52, 0.95, 1.5), [0, 0.5, 1, 1.5]);
  assert.equal(new Set(at(3, 3.15, 3.3, 3.42, 3.6, 3.8)).size, 6);
});
