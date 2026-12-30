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
  return Object.assign(card.children.at(-1).children, { said:card.children.find(n => n.cls === "q").text, notes:card.children.map(n => n.text).join("\n") });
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

test("失败卡片只写用户说的话，工具名带上参数", () => {
  const card = buttons({ state: "failed", canRetry: true, text: '写到md里\n\n[komo selection]\n[{"source":"谱"}]', events: [{ type: "tool_start", id: "a", name: "find_tool", args: { query: "notes" } }, { type: "tool_end", id: "a", ok: true }] });
  assert.equal(card.said, "写到md里");
  assert.match(card.notes, /找工具 “notes”（返回成功）/);
});
