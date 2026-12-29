import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { assets } from "../electron/assets.mjs";
import { CONTEXT, prepareStudy, selectPages } from "../electron/renderer/study-context.js";

test("桌面资源清单包含阅读器及全部界面模块，不暴露预加载脚本", () => {
  for (const [url, [file]] of assets) assert.ok(existsSync(file), url);
  for (const name of readdirSync(new URL("../electron/renderer/", import.meta.url))) {
    if (/\.(js|css)$/.test(name)) assert.ok(assets.has("/" + name), name);
  }
  for (const name of ["decode/jbig2_nowasm_fallback.js", "decode/openjpeg_nowasm_fallback.js", "cmaps/UniGB-UTF16-H.bcmap", "fonts/LiberationSans-Regular.ttf"]) assert.ok(assets.has("/pdf/" + name), name);
  assert.equal(assets.has("/preload.cjs"), false);
  assert.equal(assets.has("/main.mjs"), false);
});

test("短谱全选，长谱优先指定页和正在阅读的页，按阅读顺序去重", () => {
  assert.deepEqual(selectPages(2, 2, 4), [1, 2]);
  assert.deepEqual(selectPages(18, 9, 4, "第 12 页和 page 12"), [1, 9, 12, 18]);
  assert.deepEqual(selectPages(18, 9, 1, "第 19 页和第 8 页"), [8]);
  assert.deepEqual(selectPages(18, 9, 0), []);
});

test("跨标签的选区和文本只占一张图，PDF 使用剩余配额，附件编号按图片连续排列", async () => {
  const image = { toBlob: done => done(new Blob(["test"])) };
  const refs = [
    { label:"练习.tab", text:"第 8 小节" },
    { label:"教材.pdf", image },
    { pages: (limit, question) => selectPages(10, 6, limit, question).map(n => ({ label:"谱例.pdf", text:String(n), image })) },
  ];
  let count = 0;
  const result = await prepareStudy(refs, "1234abcd", "第 7 页", async (method, id) => {
    assert.equal(method, "studyClip");
    assert.equal(id, "1234abcd");
    return "clip-" + ++count;
  });
  assert.deepEqual(result.files, ["clip-1", "clip-2", "clip-3", "clip-4"]);
  const records = JSON.parse(result.suffix.slice(CONTEXT.length));
  assert.deepEqual(records.map(r => r.image), [undefined, 1, 2, 3, 4]);
  assert.deepEqual(records.slice(2).map(r => r.excerpt), ["1", "6", "7"]);
});

test("长笔记不能挤掉另一份资料，图片可以没有文本", async () => {
  const refs = [{label:"笔记",text:"字".repeat(16000)},{label:"选区",text:"第 8 小节"}];
  const {suffix} = await prepareStudy(refs, "test", "", () => assert.fail());
  const parts = JSON.parse(suffix.slice(CONTEXT.length));
  assert.ok(parts[0].excerpt.endsWith("（节选）"));
  assert.equal(parts[1].excerpt,"第 8 小节");
});
