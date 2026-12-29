import assert from "node:assert/strict";
import { test } from "node:test";
import { renderOutbox } from "../web/activity.js";

function buttons(item, retry) {
  const el = (tag, cls, text) => ({
    tag, cls, text, dataset: {}, children: [],
    append(...nodes) { this.children.push(...nodes); },
  });
  const log = { querySelectorAll: () => [], querySelector: () => null };
  let card;
  renderOutbox({
    state: { session: { id: "chat" }, queue: [], reviews: [{ turnId: "turn", text: "原文", events: [], ...item }] },
    log, el, rows: [], retry, append: node => { card = node; },
  });
  return card.children.at(-1).children;
}

test("中断卡片直接重试原轮，请求期间禁用按钮，失败后可以再次点击", async () => {
  const calls = [];
  const controls = buttons({ state: "interrupted", canRetry: true }, async (...args) => {
    calls.push(args);
    if (calls.length === 1) throw new Error("断线");
  });
  const retry = controls.find(b => b.text === "重试");
  const first = retry.onclick();
  assert.ok(controls.every(b => b.disabled));
  await first;
  assert.ok(controls.every(b => !b.disabled));
  await retry.onclick();
  assert.deepEqual(calls, [["turn", "chat"], ["turn", "chat"]]);
});

test("失败的用户消息允许重试，自动任务不提供重试", () => {
  for (const canRetry of [true, false]) {
    assert.equal(buttons({ state: "failed", canRetry }).some(b => b.text === "重试"), canRetry);
  }
});
