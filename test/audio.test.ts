import { analyzeSamples } from "../src/music/analysis.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, RATE, retrack } from "../src/music/audio.js";
import { alignBar, segments } from "../src/music/transcribe.js";

/** 拨弦的近似：几个谐波，指数衰减 */
function pluck(x: Float32Array, time: number, midi: number) {
  const f = 440 * 2 ** ((midi - 69) / 12), from = Math.round(time * RATE);
  for (let i = 0; i < RATE * 0.8 && from + i < x.length; i++) {
    const t = i / RATE;
    for (let h = 1; h <= 5; h++) x[from + i] += 0.15 / h * Math.sin(2 * Math.PI * f * h * t) * Math.exp(-t * (4 + h)) * Math.min(1, t / 0.003);
  }
}

test("100 BPM 的八分音符：起音、速度和音高都对", () => {
  const notes = Array.from({ length: 64 }, (_, i) => ({ time: 0.4 + i * 0.3, midi: [48, 52, 55, 60, 64, 60, 55, 52][i % 8] }));
  const x = new Float32Array(RATE * 21);
  for (const n of notes) pluck(x, n.time, n.midi);
  const a = analyze(x);
  assert.ok(Math.abs(a.bpm - 100) < 1, `bpm ${a.bpm}`);
  const heard = notes.map((n) => a.onsets.find((o) => Math.abs(o.time - n.time) < 0.04));
  assert.ok(heard.filter(Boolean).length >= 62);
  assert.ok(heard.filter((o, i) => o?.pitches.some((p) => p.midi === notes[i].midi)).length >= 56);
  const segs = segments(a);
  assert.equal(segs[0].first, 0); assert.equal(segs.at(-1)!.last, a.onsets.length - 1);
  for (let i = 1; i < segs.length; i++) assert.equal(segs[i].first, segs[i - 1].last + 1);
  assert.ok(segs.every((s) => s.end - s.start < 16));
});

test("静音不会算出音来", () => {
  assert.equal(analyze(new Float32Array(RATE * 3)).onsets.length, 0);
});

test("告诉它真正的速度后，拍子落在强拍上", () => {
  // 70 BPM 的八分音符，从 0.7 秒开始
  const gap = 60 / 70, onsets = Array.from({ length: 80 }, (_, i) => ({ time: 0.7 + i * gap / 2, strength: i % 2 ? 0.9 : 0.4, pitches: [] }));
  const { beats } = retrack({ duration: 36, bpm: 112, beats: [], onsets }, 70, [onsets[2].time, onsets[8].time, onsets[14].time]);
  for (const i of [2, 8, 14, 40]) assert.ok(beats.some((b) => Math.abs(b - onsets[i].time) < 0.05), `第 ${i} 个`);
  assert.ok(beats.slice(1).every((b, i) => Math.abs(b - beats[i] - gap) < 0.06));
});

test("换和弦都落在第 2 拍时，小节线后移一拍；分散时不动", () => {
  assert.equal(alignBar([4, 7, 10, 13, 18], 3, 3), 4);
  assert.equal(alignBar([3, 8, 9, 11, 12, 14, 15], 3, 3), 3);
  assert.equal(alignBar([], 4, 2), 2);
});

test("后台分析移交缓冲区，结果和原算法一致，运行中可以取消", async () => {
  const samples = new Float32Array(RATE * 3);
  for (let i = 0; i < 6; i++) pluck(samples, i / 2, 55);
  const expected = analyze(samples);
  const controller = new AbortController();
  const pending = analyzeSamples(samples, controller.signal);
  assert.equal(samples.byteLength, 0);
  assert.deepEqual(await pending, expected);
  const next = analyzeSamples(new Float32Array(RATE * 3), controller.signal);
  controller.abort();
  await assert.rejects(next, /abort/i);
});
