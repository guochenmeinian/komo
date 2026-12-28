import assert from "node:assert/strict";
import { test } from "node:test";
import { recordPractice, progress } from "../src/music/practice.js";

test("以本地周一开始新一周，保留上周最后练习位置", () => {
  const sunday = new Date(2026, 11, 27, 23, 59), monday = new Date(2026, 11, 28, 0, 1);
  const p = recordPractice(undefined, { from: 5, to: 6 }, 0.75, 4, sunday);
  assert.equal(progress(p, sunday).today, true);
  assert.equal(progress(p, monday).count, 0);
  assert.equal(progress(p, monday).today, false);
  assert.equal(progress(p, monday).from, 5);
  assert.throws(() => recordPractice(p, p, 1, 8));
});

test("练习记录支持百分之一精度，不从速度推断水平", () => {
  for (const speed of [0.25, 0.58, 0.83, 1, 1.25, 1.99, 2]) {
    const p = recordPractice(undefined, {from:8, to:10}, speed, 2);
    assert.equal(progress(p).speed, speed);
    assert.equal("tip" in progress(p), false);
  }
  for (const invalid of [0.24, 2.01, 0.755, NaN, Infinity, "83"]) {
    assert.throws(() => recordPractice(undefined, {from:8, to:10}, invalid, 2));
  }
});
