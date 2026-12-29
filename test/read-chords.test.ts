import assert from "node:assert/strict";
import { test } from "node:test";
import { meters, pickBars, plausible, readChords, settle, type ScoreLine } from "../src/music/read-chords.js";
// @ts-expect-error 渲染端的纯函数，没有类型
import { scoreLines } from "../electron/renderer/score-lines.js";

test("同一小节几次读数：多数定，漏看不算没有，全不一样就标出来", () => {
  assert.deepEqual(settle(["3", "3"]), { bar: "3", sure: true });
  assert.deepEqual(settle(["-", "-", "4"]), { bar: "4", sure: false });
  assert.deepEqual(settle(["-", "-"]), { bar: "-", sure: true });
  assert.deepEqual(settle(["1:3 2.5:6m", "1:3 3:6m", "1:3 2.5:6m"]), { bar: "1:3 2.5:6m", sure: true });
  assert.equal(settle(["1", "2", "3"]).sure, false);
  assert.equal(settle(["1", "1", "2", "2"]).sure, false);
});

test("换拍号过半才留，和弦照常投票", () => {
  assert.deepEqual(meters(["T2/4 4m", "T2/4 1:4m"]), ["T2/4 4m", "T2/4 4m"]);
  assert.deepEqual(meters(["T2/4 4", "4", "1:1 3:3"]), ["4", "4", "1:1 3:3"]);
  assert.deepEqual(meters(["T2/4", "-"]), ["-", "-"]);
});

test("每行读两遍，不一致才读第三遍；标题不算，读不出的行报出来", async () => {
  const line = (n: number, measures = 2): ScoreLine => ({ page: 1, line: n, measures, image: new Uint8Array([n]) });
  const said: Record<number, string[]> = { 1: ['{"music":false}', '{"music":false}'], 2: ['x {"music":true,"text":"雖然","bars":["1:1","5m7 17"]}', '{"music":true,"bars":["1","5m7 17"]}'],
    3: ['{"music":true,"bars":["1:3 3:6m","2"]}', '{"music":true,"bars":["1:3 2.5:6m","2"]}', '{"music":true,"bars":["1:3 2.5:6m","2"]}'], 4: ["乱", '{"music":true,"bars":["1"]}', "乱", '{"music":true,"bars":["1:322 2:261","2"]}'] };
  const calls: number[] = [];
  const got = await readChords([1, 2, 3, 4].map((n) => line(n)), async ({ image }) => { const n = Buffer.from(image, "base64")[0]!; calls.push(n); return said[n]!.shift()!; });
  assert.deepEqual(got.lines.map((l) => l.bars), [["1", "5m7 17"], ["1:3 2.5:6m", "2"], ["-", "-"]]);
  // 第 4 行怎么都读不出：占住小节并标出来，后面的编号不错位
  assert.deepEqual(got.bars, ["1", "5m7 17", "1:3 2.5:6m", "2", "-", "-"]);
  assert.deepEqual(got.unsure.map((u) => u.bar), [5, 6]);
  assert.deepEqual(got.lines.map((l) => l.from), [1, 3, 5]);
  assert.deepEqual(calls.sort(), [1, 1, 2, 2, 3, 3, 3, 4, 4, 4, 4]);
  await assert.rejects(readChords([line(1)], async () => { throw new Error("没有额度"); }), /没有额度/);
});

test("旋律数字不算和弦；分段首尾相接才做谱", () => {
  for (const ok of ["-", "1", "5m7 17", "1:4#m7-5 3:/5", "|: 1", "T2/4 4m", "1sus2", "67-9", "3bM7", "7ø", "Dm7", "Bb/D", "1+"]) assert.ok(plausible(ok), ok);
  for (const bad of ["1:322 2:261", "65", "7 -", "1:353", "EG"]) assert.ok(!plausible(bad), bad);
  const bars = ["1", "3", "4", "2"], pick = (...s: [string, number, number][]) => pickBars(s.map(([name, from, to]) => ({ name, from, to })), bars);
  assert.deepEqual(pick(["A", 1, 2], ["B", 3, 4]), [{ name: "A", bars: ["1", "3"] }, { name: "B", bars: ["4", "2"] }]);
  assert.deepEqual(pickBars([{ name: "A", from: 1, to: 4, bars: ["抄错"] }], bars), [{ name: "A", bars }]);
  assert.throws(() => pick(["A", 1, 2], ["B", 2, 4]), /第 3 小节开始/);
  assert.throws(() => pick(["A", 1, 3]), /第 4–4 小节/);
  assert.throws(() => pickBars([{ name: "A", from: 1, to: 2 }], undefined), /score_chords/);
});

test("切行和小节：方框、数字 1、双线都不会认错", () => {
  const w = 1200, h = 1800, page = new Uint8Array(w * h).fill(250);
  const box = (x: number, y: number, a: number, b: number) => { for (let j = y; j < y + b; j++) for (let i = x; i < x + a; i++) page[j * w + i] = 20; };
  const row = (y: number, bars: number[]) => {
    for (const x of bars) box(x, y, 4, 34);
    for (let x = bars[0]! + 40; x < bars.at(-1)! - 30; x += 60) if (bars.every((b) => Math.abs(b - x) > 25)) { box(x, y + 10, 4, 20); box(x - 5, y + 28, 14, 3); }
    for (const [i, x] of bars.slice(0, -1).entries()) if (bars[i + 1]! - x > 20) { box(x + 20, y - 40, 44, 3); box(x + 20, y - 12, 44, 3); box(x + 20, y - 40, 3, 30); box(x + 61, y - 40, 3, 30); }
  };
  row(300, [80, 89, 350, 620, 900, 1120]);
  row(600, [80, 430, 800, 1120]);
  assert.deepEqual(scoreLines(page, w, h).map((l: { columns: unknown[] }) => l.columns.length), [4, 3]);
  assert.deepEqual(scoreLines(new Uint8Array(w * h).fill(255), w, h), []);
});
