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

test("建议根据打卡日、练习速度和目标变化，不把天数当成演奏评分", () => {
  const monday = new Date(2026, 11, 28), tuesday = new Date(2026, 11, 29);
  const p = recordPractice(undefined, { from: 8, to: 10 }, 0.5, 2, monday);
  assert.match(progress(p, monday).tip, /不看谱/);
  assert.match(progress(p, tuesday).tip, /0.75×/);
  const second = recordPractice(p, p, 0.75, 2, tuesday);
  assert.match(progress(second, tuesday).tip, /目标已完成/);
});
