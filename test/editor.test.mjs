import assert from "node:assert/strict";
import { test } from "node:test";
import { lineClasses, lineMarks, nextPrefix } from "../electron/renderer/editor.js";
import { md } from "../web/render.js";

test("每行的样式看上下文：frontmatter 和代码块里的 # 不是标题", () => {
  assert.deepEqual(lineClasses(["---", "a: 1", "---", "# 一", "#", "#标签", "```", "# x", "```", "- a", "> b", "---"]),
    ["l-front", "l-front", "l-front", "l-h l-h1", "l-h l-h1", "", "l-code", "l-code", "l-code", "l-list", "l-quote", "l-rule"]);
});

test("行内标记只算区间，不改文字", () => {
  const line = "见 [[F 和弦]] 和 **重点**、*慢*，2 * 3 * 4";
  const parts = lineMarks(line, "").filter(([kind]) => kind !== "mark").map(([kind, a, b]) => [kind, line.slice(a, b)]);
  assert.deepEqual(parts, [["link", "F 和弦"], ["strong", "重点"], ["em", "慢"]]);
  assert.deepEqual(lineMarks("**x**", "l-code"), []);
});

test("列表回车续编号和待办，空项结束列表", () => {
  assert.equal(nextPrefix("  9. 练习"), "  10. ");
  assert.equal(nextPrefix("- [x] 调音"), "- [ ] ");
  assert.equal(nextPrefix("- "), "");
  assert.equal(nextPrefix("普通文字"), undefined);
});

test("预览支持斜体，乘号不受影响", () => {
  assert.match(md("*慢练* 和 **重点**"), /<em>慢练<\/em> 和 <b>重点<\/b>/);
  assert.doesNotMatch(md("2 * 3 * 4 和 a*b*c"), /<em>/);
});
