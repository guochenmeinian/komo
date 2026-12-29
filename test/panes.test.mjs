import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanOrder, swap } from "../electron/renderer/panes.js";

test("存坏的面板顺序会还原", () => {
  assert.deepEqual(cleanOrder(["chat","notes","doc"]), ["chat","notes","doc"]);
  for (const bad of [undefined, "chat", ["chat"], ["chat","chat","doc"], ["chat","x","doc"]]) assert.deepEqual(cleanOrder(bad), ["doc","chat","notes"]);
});
test("面板换到另一块的位置，跨过没打开的面板也对", () => {
  assert.deepEqual(swap(["doc","chat","notes"],"doc","chat"), ["chat","doc","notes"]);
  assert.deepEqual(swap(["doc","chat","notes"],"doc","notes"), ["chat","notes","doc"]);
  assert.deepEqual(swap(["doc","chat","notes"],"notes","doc"), ["notes","doc","chat"]);
});
