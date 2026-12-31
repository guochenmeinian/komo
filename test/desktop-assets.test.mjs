import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { assets } from "../electron/assets.mjs";
import { sourceInfo, CONTEXT, prepareStudy, selectPages } from "../electron/renderer/study-context.js";

test("桌面资源清单包含阅读器及全部界面模块，不暴露预加载脚本", () => {
  for (const [url, [file]] of assets) assert.ok(existsSync(file), url);
  for (const name of readdirSync(new URL("../electron/renderer/", import.meta.url))) {
    if (/\.(js|css)$/.test(name)) assert.ok(assets.has("/" + name), name);
  }
  for (const name of ["decode/jbig2_nowasm_fallback.js", "decode/openjpeg_nowasm_fallback.js", "cmaps/UniGB-UTF16-H.bcmap", "fonts/LiberationSans-Regular.ttf"]) assert.ok(assets.has("/pdf/" + name), name);
  assert.equal(assets.has("/preload.cjs"), false);
  assert.equal(assets.has("/main.mjs"), false);
});

test("默认不传 PDF 图片，明确提到的页面按阅读顺序去重", () => {
  assert.deepEqual(selectPages(2, 2, 4,"今天练什么"), []);
  assert.deepEqual(selectPages(18, 9, 4, "第 12 页和 page 12"), [12]);
  assert.deepEqual(selectPages(18, 9, 1, "第 19 页和第 8 页"), [8]);
  assert.deepEqual(selectPages(18, 9, 0, "这一页"), []);
  assert.deepEqual(selectPages(18, 9, 4, "这页怎么练"), [9]);
});

test("跨标签的选区和文本只占一张图，PDF 使用剩余配额，附件编号按图片连续排列", async () => {
  const image = { toBlob: done => done(new Blob(["test"])) };
  const refs = [
    { label:"练习.tab", text:"第 8 小节" },
    { label:"教材.pdf", image },
    { pages: (limit, question) => selectPages(10, 6, limit, question).map(n => ({ label:"谱例.pdf", text:String(n), image })) },
  ];
  let count = 0;
  const result = await prepareStudy(refs, "1234abcd", "第 7 页、这页和第 1 页、第 8 页", async (method, id) => {
    assert.equal(method, "studyClip");
    assert.equal(id, "1234abcd");
    return "clip-" + ++count;
  });
  assert.deepEqual(result.files, ["clip-1", "clip-2", "clip-3", "clip-4"]);
  const records = JSON.parse(result.suffix.slice(CONTEXT.length));
  assert.deepEqual(records.map(r => r.image), [undefined, 1, 2, 3, 4]);
  assert.deepEqual(records.slice(2).map(r => r.excerpt), ["1", "7", "8"]);
});

test("长笔记不能挤掉另一份资料，图片可以没有文本", async () => {
  const refs = [{label:"笔记",text:"字".repeat(16000)},{label:"选区",text:"第 8 小节"}];
  const {suffix} = await prepareStudy(refs, "test", "", () => assert.fail());
  const parts = JSON.parse(suffix.slice(CONTEXT.length));
  assert.ok(parts[0].excerpt.endsWith("（节选）"));
  assert.equal(parts[1].excerpt,"第 8 小节");
});

test("旧引用拆分类型和标题，新引用保留文件路径与范围", async () => {
  assert.deepEqual(sourceInfo({source:"练习 · 和弦谱 · 全曲"}), {kind:"chart",title:"练习",range:undefined});
  assert.equal(sourceInfo({source:"笔记 · 本次对话"}).title,"本次对话");
  const {suffix} = await prepareStudy([{label:"练习",kind:"chart",range:"第 5–8 小节",text:"F"},
    {label:"练习",kind:"note",path:"/notes/练习.md",active:true}], "chat","",()=>assert.fail());
  const [chart,note] = JSON.parse(suffix.slice(CONTEXT.length));
  assert.deepEqual(sourceInfo(chart), {kind:"chart",title:"练习",range:"第 5–8 小节"});
  assert.deepEqual(note,{kind:"note",source:"练习",path:"/notes/练习.md",active:true});
});

test("PDF 检索可继续翻页，扫描页和越界裁剪有明确反馈",async()=>{
  const {inspectPdf}=await import("../electron/renderer/study-context.js");
  const doc={numPages:25,getPage:async n=>({getTextContent:async()=>({items:n===8?[]:[{str:n===23?"Jazz harmony":"练习"}]})})};
  const args={action:"search",query:"jazz"};
  const first=await inspectPdf(doc,args);
  assert.deepEqual(first.no_text_layer,[8]);
  assert.equal(first.next_page,21);
  const last=await inspectPdf(doc,{...args,page:first.next_page});
  assert.equal(last.matches[0].page,23);
  assert.equal(last.next_page,null);
  await assert.rejects(inspectPdf(doc,{action:"view",crop:{x:.7,y:0,width:.4,height:1}}),/截图/);
});

test("文档区按章节和 OCR 正文查找，保留 PDF 页码、书页与续读位置",async()=>{
  const {indexedPages}=await import("../electron/renderer/books.js");
  const book={pages:["Title",...Array(23).fill("Horizontal   movement")],topics:{2:"横向移动",4:"指型"},printedOffset:1};
  assert.deepEqual(indexedPages(book,{action:"outline"}).matches.map(m=>m.page),[2,4]);
  assert.equal(indexedPages(book,{action:"search",query:"指型"}).matches[0].printed,5);
  const hits=indexedPages(book,{action:"search",query:"horizontal movement"});
  assert.equal(hits.next_page,22);
  assert.equal(indexedPages(book,{action:"search",query:"movement",page:22}).matches.length,3);
});

test("普通问题只引用 PDF 位置，不渲染、不取文字、不创建临时附件", async()=>{
  const {documentPages}=await import("../electron/renderer/study-context.js");
  const doc={numPages:63,getPage:()=>assert.fail("不应解码页面")};
  const refs=[{pages:(limit,q)=>documentPages(doc,"教材.pdf",10,limit,q)}];
  const result=await prepareStudy(refs,"abc","今天练什么？",()=>assert.fail());
  assert.deepEqual(result.files,[]);
  assert.deepEqual(JSON.parse(result.suffix.slice(CONTEXT.length)),[
    {kind:"pdf",source:"教材.pdf",active:true,page:10,pages:63}
  ]);
});
