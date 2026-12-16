/** 命令行格式：只测去掉颜色后的文字。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fmtTokens, header, Indenter, statusLine, stripAnsi, toolCallLine, toolResultLines, traceUrl } from "../src/surfaces/cli-ui.js";

test("token 数缩写，状态行带缓存命中率和上下文占比", () => {
  assert.deepEqual([fmtTokens(999), fmtTokens(1573), fmtTokens(102_400)], ["999", "1.6k", "102k"]);
  const line = stripAnsi(statusLine({ steps: 2, ms: 2500, input: 874, cacheRead: 2304, output: 87, context: 1700, contextLimit: 102_400, traceId: "ab64b24f0000" }));
  assert.equal(line, "── 2 步 · 2.5s · 输入 874 · 缓存 2.3k (72%) · 输出 87 · 上下文 1.7k/102k · 追踪 ab64b24f ──");
});

test("工具行：根目录下的路径显示成相对的；结果最多 3 行", () => {
  const root = "/x/komo/sandbox";
  assert.equal(stripAnsi(toolCallLine("fs__read_text_file", { path: `${root}/plan.md` }, root)), "fs__read_text_file  path=sandbox/plan.md");
  assert.deepEqual(toolResultLines("a\nb\n\nc\nd\ne", true).map(stripAnsi), ["a", "b", "c", "… 还有 2 行"]);
  assert.deepEqual(toolResultLines("", true).map(stripAnsi), ["(空)"]);
});

test("流式文本每行缩进两格，增量从行中间断开也对", () => {
  let s = "";
  const ind = new Indenter((x) => { s += x; });
  ["第一", "行\n第二行\n", "\n第", "三行"].forEach((d) => ind.write(d));
  assert.equal(s, "  第一行\n  第二行\n\n  第三行");
});

test("trace 地址：LANGFUSE_UI 优先，项目默认 komo", () => {
  assert.equal(traceUrl("t1", { LANGFUSE_HOST: "http://localhost:3200/" }), "http://localhost:3200/project/komo/traces/t1");
  assert.equal(traceUrl("t1", {}), undefined);
});

test("启动信息块：一行一项，中英文标签都能对齐", () => {
  assert.deepEqual(header("komo", [["模型", "m"], ["文件目录", "~/x"]]).map(stripAnsi), ["  ◆ komo", "    模型      m", "    文件目录  ~/x"]);
});
