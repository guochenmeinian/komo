import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkChart, showTools, type ChartSpec } from "../src/tools/show.js";
import { readForPreview } from "../src/surfaces/files.js";
// @ts-expect-error 浏览器里的模块，没有类型
import { compareCells, inRoot, md, parseCsv, shown, ticks } from "../web/render.js";
// @ts-expect-error 同上
import { producedFiles, toolLabel } from "../web/activity.js";
import { toolGroups } from "../src/tools/catalog.js";

test("表格：对齐、转义的竖线、没写满的行", () => {
  const html = md("| 项目 | 金额 |\n|---|---:|\n| a\\|b | 12 |\n| 只有一格 |\n\n后面");
  assert.match(html, /<th>项目<\/th><th class="right">金额<\/th>/);
  assert.match(html, /<td>a\|b<\/td><td class="right">12<\/td>/);
  assert.match(html, /<td>只有一格<\/td><td class="right"><\/td>/);
  assert.match(html, /<\/table><\/div><p>后面<\/p>$/);
});

test("列表：嵌套不打断编号，空行隔开的也算同一个列表", () => {
  assert.equal(md("1. 甲\n   - 子项\n2. 乙"), "<ol><li>甲<ul><li>子项</li></ul></li><li>乙</li></ol>");
  assert.equal(md("1. 甲\n\n2. 乙"), "<ol><li>甲</li><li>乙</li></ol>");
  assert.equal(md("3. 丙"), '<ol start="3"><li>丙</li></ol>');
});

test("模型写的 HTML 和危险链接不会变成真的标签", () => {
  assert.doesNotMatch(md('<img src=x onerror="alert(1)"> [点](javascript:alert(1))'), /<img|<a /);
  assert.doesNotMatch(md('![x" onload="y](a.png)'), /" onload="/);
  assert.match(md("`**不加粗**`"), /<code>\*\*不加粗\*\*<\/code>/);
});

test("图片：远处的只给链接，本地的留给界面读", () => {
  assert.match(md("![图](https://a.com/x.png)"), /<a href="https:\/\/a.com\/x.png"/);
  assert.match(md("![图](out/x.png)"), /class="md-image" data-src="out\/x.png"/);
  assert.equal(inRoot("/w/out/x.png", "/w"), "out/x.png");
  assert.equal(inRoot("./out/x.png", "/w"), "out/x.png");
  for (const bad of ["../x.png", "/etc/x.png", "~/x.png", "file:///x.png"]) assert.equal(inRoot(bad, "/w"), null);
});

test("CSV：引号里的逗号和换行；排序把带单位的数字当数字", () => {
  assert.deepEqual(parseCsv('a,b\r\n"1,2","x\ny"\r\n"他说""好""",'), [["a", "b"], ["1,2", "x\ny"], ['他说"好"', ""]]);
  assert.deepEqual(["€1,200", "¥90", "38%", "无"].sort(compareCells), ["38%", "¥90", "€1,200", "无"]);
});

test("图表刻度：整齐、含 0、盖住数据", () => {
  assert.deepEqual(ticks(3, 87), [0, 50, 100]);
  assert.deepEqual(ticks(-4, 9), [-5, 0, 5, 10]);
  for (const [a, b] of [[0, 0], [0.1, 0.37], [1200, 98000]]) { const t = ticks(a, b); assert.ok(t[0] <= Math.min(0, a) && t.at(-1) >= b && t.length >= 2); }
});

test("图表数据对不上就退回给模型", () => {
  const ok: ChartSpec = { type: "bar", title: "t", labels: ["a", "b"], series: [{ name: "s", values: [1, null] }] };
  checkChart(ok);
  assert.throws(() => checkChart({ ...ok, series: [{ name: "s", values: [1] }] }), /1 values for 2 labels/);
  assert.throws(() => checkChart({ ...ok, type: "line", labels: ["a"], series: [{ name: "s", values: [1] }] }), /at least 2/);
});

test("show_file 只认工作目录里的文件，隐藏文件和指到外面的链接不行", async () => {
  const base = mkdtempSync(join(tmpdir(), "komo-show-")), cwd = join(base, "w");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "a.csv"), "x\n1");
  writeFileSync(join(cwd, ".env"), "k");
  writeFileSync(join(base, "out.txt"), "x");
  symlinkSync(join(base, "out.txt"), join(cwd, "link.txt"));
  const tool = showTools({ cwd: () => cwd, dataDir: join(base, "data") })[0];
  const run = async (path: string) => tool.run({ path } as never, {} as never);
  assert.match(String(await run("a.csv")), /a\.csv/);
  for (const bad of [".env", "link.txt", "../out.txt", "none.txt", "."]) await assert.rejects(run(bad));
});

test("三个引擎给展示工具起的名字都认得", () => {
  const args = { path: "a.png" };
  for (const name of ["show_file", "komo_native__claude__mcp__komo__show_file"]) {
    assert.deepEqual(shown(name, args), { kind: "file", input: args });
    assert.equal(toolLabel(name, args), "展示 a.png");
  }
  const codex = { server: "komo", tool: "show_file", arguments: args };
  assert.deepEqual(shown("komo_native__codex__komo_show_file", codex), { kind: "file", input: args });
  assert.equal(toolLabel("komo_native__codex__komo_show_file", codex), "展示 a.png");
  const call = (tool: string, input: object) => toolLabel(`komo_native__codex__komo_${tool}`, { server: "komo", tool, arguments: input });
  assert.equal(call("song_rehear", { from_bar: 9, to_bar: 12 }), "重听 第 9–12 小节");
  assert.equal(call("new_tool", {}), "new_tool", "没起名的也不露前缀");
  assert.equal(toolLabel("komo_native__claude__mcp__komo__chart_write", { bars: [{}, {}] }), "写进吉他谱 2 小节");
  assert.equal(shown("show_chart", { labels: [] }), null);
});

test("Pi 写的文件也出现在对话里", () => {
  assert.deepEqual(producedFiles("write", { path: "a/b.md" }, "/w"), ["a/b.md"]);
  assert.deepEqual(producedFiles("edit", { path: "/w/b.md" }, "/w"), ["b.md"]);
  assert.deepEqual(producedFiles("write", { path: "/etc/b.md" }, "/w"), []);
});

test("二进制文件不当文字显示", () => {
  const root = mkdtempSync(join(tmpdir(), "komo-bin-"));
  writeFileSync(join(root, "a.pdf"), Buffer.from([37, 80, 68, 70, 0, 1]));
  assert.throws(() => readForPreview(root, "a.pdf"), /不能在这里预览/);
});

test("操作记录里每个工具都有中文说明，读教材写明做了什么", () => {
  const names = toolGroups.flatMap(g => g.names.split(" "));
  assert.deepEqual(names.filter(n => toolLabel(n, {}) === n), []);
  const book = "Linear Expressions.pdf";
  assert.equal(toolLabel("document_read", { action:"outline", book }), "看目录 《Linear Expressions》");
  assert.equal(toolLabel("document_read", { action:"search_library", query:"小调" }), "搜索笔记和教材 “小调”");
  assert.equal(toolLabel("document_read", { action:"view", book, page:5 }), "看《Linear Expressions》 第 5 页");
});
