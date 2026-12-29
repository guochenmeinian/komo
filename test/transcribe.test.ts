import assert from "node:assert/strict";
import { test } from "node:test";
import { glide, RATE, steady, type Analysis } from "../src/music/audio.js";
import { finger } from "../src/music/fingering.js";
import { evidence, type Chroma } from "../src/music/harmony.js";
import { STANDARD, type Note } from "../src/music/score.js";
import { frameTimes } from "../src/music/transcribe.js";

const gap = 60 / 103;
/** 八分音符，切分多：强音常在弱拍上 */
const song = (warp = (t: number) => t): Analysis => ({ duration: 82, bpm: 105, beats: [], onsets: Array.from({ length: 270 }, (_, i) => ({ time: warp(0.76 + i * gap / 2), strength: i % 3 ? 0.4 : 0.9, pitches: [] })) });
const changes = Array.from({ length: 16 }, (_, i) => 0.76 + i * 8 * gap / 2);

test("速度稳定的歌用固定网格，换和弦有几次抢拍也不会把小节线带跑", () => {
  const g = steady(song(), 104, 4, changes.map((t, i) => i % 5 === 3 ? t - gap / 2 : t))!;
  assert.ok(Math.abs(g.bpm - 103) < 0.3, `bpm ${g.bpm}`);
  const bar = 4 * gap, off = (g.beats[g.firstBeat] - 0.76) / bar;
  assert.ok(Math.abs(off - Math.round(off)) * 4 < 0.15);
});
test("忽快忽慢的演奏不套固定网格", () => {
  const warp = (t: number) => t + 0.8 * Math.sin(t / 6);
  assert.equal(steady(song(warp), 103, 4, changes.map(warp)), undefined);
});

const note = (time: number, string: number, fret: number): Note => ({ id: time * 100, time, beat: time, string, midi: STANDARD[string - 1] + fret, sure: 1 });
const shape = (notes: Note[]) => notes.map((n) => `${n.string}/${n.midi - STANDARD[n.string - 1]}`);
test("左手在第 7 品时，1 弦 3、5、7 品改到 2 弦 8、10 品和 1 弦 7 品", () => {
  const line = [note(3, 1, 3), note(3.3, 1, 5), note(3.6, 1, 7)];
  assert.deepEqual(shape(finger(line, [{ time: 3.2, fret: 7 }], STANDARD)), ["2/8", "2/10", "1/7"]);
  assert.deepEqual(shape(finger(line, [], STANDARD)), ["1/3", "1/5", "1/7"]);
});
test("同时响的音不会排到同一根弦上，音高不变", () => {
  const chord = [note(1, 6, 8), note(1, 4, 8), note(1, 3, 9)], out = finger(chord, [{ time: 1, fret: 8 }], STANDARD);
  assert.equal(new Set(out.map((n) => n.string)).size, 3);
  assert.deepEqual(out.map((n) => n.midi), chord.map((n) => n.midi));
});

test("和弦证据：每行从一个起音开始，低音和和弦对得上", () => {
  const row = (on: number[]) => Array.from({ length: 12 }, (_, i) => on.includes(i) ? 1 / on.length : 0);
  const c: Chroma = { bass: Array(20).fill(row([4])), notes: Array(20).fill(row([4, 7, 11, 2])) };
  const lines = evidence(c, [{ time: 0 }, { time: 0.2 }, { time: 1 }]).split("\n");
  assert.deepEqual(lines.map((l) => l.split(" | ")[0]), ["0", "2"]);
  assert.match(lines[0], /\| Em7 /);
});
test("截图在一段里均匀分布", () => {
  const a = song(), t = frameTimes(a, { index: 0, start: 0, end: 15, first: 0, last: 47 }, 10);
  assert.equal(t.length, 10);
  assert.ok(t.slice(1).every((x, i) => x > t[i] && x - t[i] < 3));
});

test("推弦量得出升了几个半音，平着的音不算", () => {
  const tone = (pitch: (t: number) => number) => { const x = new Float32Array(RATE); let p = 0; for (let i = 0; i < x.length; i++) { p += 2 * Math.PI * 440 * 2 ** ((pitch(i / RATE) - 69) / 12) / RATE; for (let h = 1; h <= 5; h++) x[i] += Math.sin(p * h) / h / 4; } return x; };
  const up = glide(tone((t) => 67 + 2 * Math.min(1, Math.max(0, (t - 0.08) / 0.15))), 0, 0.7, 67)!;
  assert.ok(Math.abs(up.by - 2) <= 0.3, JSON.stringify(up));
  assert.equal(glide(tone(() => 67), 0, 0.7, 67), undefined);
  assert.equal(glide(tone((t) => 67 + 0.3 * Math.sin(35 * t)), 0, 0.7, 67), undefined);
});
