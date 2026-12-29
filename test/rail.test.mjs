import assert from "node:assert/strict";
import { test } from "node:test";
import { nearness, questions } from "../electron/renderer/rail.js";

test("跳转条把历史整理成一问一答，去掉附带的选区和 Markdown 记号", () => {
  assert.deepEqual(questions([
    { role:"assistant", text:"开场" },
    { role:"user", text:"讲讲内容\n\n[komo selection]\n[{}]" },
    { role:"tool", name:"read" },
    { role:"assistant", text:"## 摘要\n**重点**在第 2 页" },
    { role:"assistant", text:"第二段不取" },
    { role:"user", text:"还没答" },
  ]), [{ q:"讲讲内容", a:"摘要 重点在第 2 页" }, { q:"还没答", a:"" }]);
});
test("离光标越近的线越长", () => assert.deepEqual([0,1,2,3,4,5].map(i => nearness(i, 3)), [1,2,3,4,3,2]));
