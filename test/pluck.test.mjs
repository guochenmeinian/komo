import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FRETS, fretAt, fretFrom } from "../electron/renderer/fretboard.js";
import { readBank } from "../electron/renderer/synth.js";
import { readTakes } from "../electron/renderer/takes.js";
import { pluck, STRINGS } from "../electron/renderer/pluck.js";
import { TONES } from "../electron/renderer/tones.js";

const RATE = 48000;
/** 某个频率在一段波形里的能量 */
function energy(wave, hz, from, size) {
  let a = 0, b = 0;
  for (let i = 0; i < size; i++) { const h = .5 - .5 * Math.cos(2 * Math.PI * i / size), t = 2 * Math.PI * hz * i / RATE; a += h * wave[from + i] * Math.cos(t); b += h * wave[from + i] * Math.sin(t); }
  return a * a + b * b;
}

test("每种弦在整个指板上都不跑调", () => {
  for (const model of Object.keys(STRINGS)) for (const midi of [40, 59, 76, 86]) {
    const wave = pluck(RATE, midi, .8, model), hz = 440 * 2 ** ((midi - 69) / 12);
    const cents = [-12, -6, 0, 6, 12].map(c => energy(wave, hz * 2 ** (c / 1200), 9600, 14400));
    assert.equal(cents.indexOf(Math.max(...cents)), 2, model + " " + midi);
    assert.ok(wave.every(Number.isFinite));
  }
});
test("余音会衰减，闷音很快停", () => {
  const level = (w, at) => Math.sqrt(w.slice(at, at + 4800).reduce((s, v) => s + v * v, 0) / 4800);
  const open = pluck(RATE, 57, .8, "neck"), dead = pluck(RATE, 57, .8, "neck", true);
  assert.ok(level(open, 96000) < level(open, 2400) && level(open, 48000) > .01);
  assert.ok(dead.length < RATE / 2 && level(dead, 12000) < level(open, 12000) / 5);
});
test("用到的弦都有定义", () => { for (const t of Object.values(TONES)) if (t.string && !["real", "round"].includes(t.string)) assert.ok(STRINGS[t.string], t.name); });
test("吉他录音覆盖整个指板，每个音只对应一段", () => {
  const file = readFileSync(new URL("../electron/sounds/guitar.sf2", import.meta.url)), regions = readBank(file.buffer.slice(file.byteOffset, file.byteOffset + file.length))(0, 0);
  for (let midi = 40; midi <= 86; midi++) assert.equal(regions.filter(r => midi >= r.lo && midi <= r.hi).length, 1, String(midi));
});
test("逐音录音：指板上每个音离录音不超过两个半音，三档力度，同一档轮流换一条", async () => {
  const file = readFileSync(new URL("../electron/sounds/emily.bin", import.meta.url)), data = file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
  const ctx = { decodeAudioData:async part => { assert.equal(new TextDecoder().decode(new Uint8Array(part, 0, 4)), "OggS"); return { sampleRate:RATE, id:part.byteLength, getChannelData:() => new Float32Array(100).fill(.5) }; } };
  const takes = readTakes(ctx, data);
  for (let midi = 40; midi <= 86; midi++) assert.ok(takes.roots.some(r => Math.abs(r - midi) <= 2), String(midi));
  assert.equal(takes.pick(60, .7), undefined);
  await takes.load([60]);
  const four = [1, 2, 3, 4].map(() => takes.pick(60, .7));
  assert.equal(new Set(four).size, 3);
  assert.equal(four[0], four[3]);
  assert.notEqual(takes.pick(60, .9), takes.pick(60, .5));
});
test("品距越往上越窄但不挤，点哪格就是哪品", () => {
  const gap = f => fretAt(f) - fretAt(f - 1);
  for (let f = 2; f <= FRETS; f++) assert.ok(gap(f) < gap(f - 1));
  assert.ok(gap(FRETS) / gap(1) > .6, "高把位不能挤");
  for (let f = 1; f <= FRETS; f++) assert.equal(fretFrom((fretAt(f - 1) + fretAt(f)) / 2), f);
  assert.equal(fretFrom(.01), 0);
});
