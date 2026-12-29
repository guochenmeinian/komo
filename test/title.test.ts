import assert from "node:assert/strict";
import { test } from "node:test";
import { shortTitle, titleSource } from "../src/runtime/title.js";

test("AI 起的名字去掉包装，并短到侧栏放得下", () => {
  assert.equal(shortTitle("标题：「F 和弦横按练法」。\n说明"), "F 和弦横按练法");
  assert.equal(shortTitle("一二三四五六七八九十十一十二"), "一二三四五六七八九十");
  assert.equal(shortTitle("Release checklist for Friday"), "Release checklist");
  assert.equal(shortTitle("**Fix login**"), "Fix login");
  assert.throws(() => shortTitle(" \n「」"), /再试/);
});

test("起名只看开头和结尾，每条截短", () => {
  const text = titleSource(Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `第${i}条 ` + "长".repeat(500) })));
  assert.equal(text.split("\n").length, 8);
  assert.ok(text.length < 2600 && text.includes("第0条") && text.includes("第19条") && !text.includes("第9条"));
});
