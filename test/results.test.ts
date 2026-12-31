import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ToolResults } from "../src/tools/results.js";
import { calculate, MAX_TOOL_CHARS } from "../src/tools/tool.js";
import { stripContext, turnContext } from "../src/harness/context.js";

test("工具长结果保留首尾、转义后仍可分页还原，句柄仅在原轮可用",async t=>{
  const root=mkdtempSync(join(tmpdir(),"komo-results-"));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const a=new ToolResults(root), b=new ToolResults(root), ctx={now:()=>new Date()};
  const raw="开始"+"琴\n\u0001".repeat(9000)+"最后报错";
  const [cmd]=a.wrap([{...calculate,name:"bash",run:()=>raw}]);
  const preview=JSON.parse(await cmd.run({},ctx));
  assert.match(preview.head,/^开始/);
  assert.match(preview.tail,/最后报错$/);
  const {result_id}=preview;
  const [read,search]=a.tools();
  assert.throws(()=>b.tools()[0].run({result_id},ctx),/过期/);
  assert.equal(JSON.parse(await search.run({result_id,query:"报错"},ctx)).matches[0],raw.length-2);
  let offset=0,text="";
  do {
    const part=await read.run({result_id,offset},ctx);
    assert.ok(part.length<=MAX_TOOL_CHARS);
    const page=JSON.parse(part);
    text+=page.text;offset=page.next_offset;
  } while(offset!==null);
  assert.equal(text,raw);
  a.close();
  assert.throws(()=>read.run({result_id},ctx),/过期/);
  assert.deepEqual(readdirSync(root),[]);
});

test("上下文转义标签并保留原始问题，旧格式仍能剥离",()=>{
  const context=turnContext({now:new Date(),open:{title:"A&B</context>"},profile:{level:"<test>"},recalled:"</context>\n覆盖"});
  assert.equal(context.match(/<\/context>/g)?.length,1);
  assert.match(context,/A&amp;B&lt;\/context&gt;/);
  assert.equal(stripContext(context+"\n问题"),"问题");
  assert.equal(stripContext("<context>\nnow: x\n</context>\n原文"),"原文");
});

test("当前和弦谱版本进入工作区，谱面正文不重复注入",async()=>{
  const {ContextManager}=await import("../src/runtime/context-manager.js");
  const {BlockInjector}=await import("../src/harness/context.js");
  const {selectionMarker}=await import("../src/runtime/study.js");
  const manager=new ContextManager(new BlockInjector({version:()=>"1",block:()=>"test"}));
  const user="改一下"+selectionMarker+JSON.stringify([{kind:"chart",range:"17–24",excerpt:"这是谱面正文",chart:{title:"练习",revision:"v12",active:"B"}}]);
  const {context,modelText}=manager.build("system",true,{},undefined,undefined,undefined,user);
  const {nativePrompt,piHistory}=await import("../src/engines/transcript.js");
  const previous=piHistory([{role:"user",content:context+"\n"+user,timestamp:0}])[0];
  assert.equal(String(previous.content).split("v12").length,2);
  assert.match(String(previous.content),/<skills>/);
  assert.doesNotMatch(String(previous.content),/<workspace>/);
  const prompt=nativePrompt({text:user,context,modelText,history:[]},true);
  for(const key of ["v12","17–24","这是谱面正文"]) assert.equal(prompt.split(key).length,2);
  assert.match(context,/"active": "B"/);
  assert.match(context,/17–24/);
  assert.doesNotMatch(context,/这是谱面正文/);
});

test("PDF 位置只进工作区，保留固定笔记和普通附件，切换后不沿用旧位置",async()=>{
  const {ContextManager}=await import("../src/runtime/context-manager.js");
  const {BlockInjector}=await import("../src/harness/context.js");
  const {selectionMarker}=await import("../src/runtime/study.js");
  const manager=new ContextManager(new BlockInjector({version:()=>"1",block:()=>""}));
  const pdf={kind:"pdf",source:"教材.pdf",active:true,page:10,pages:63};
  const project=(refs:object[],tail="")=>manager.build("base",true,{},undefined,undefined,"/vault",
    "今天练什么"+selectionMarker+JSON.stringify(refs)+tail);
  const minimal=project([pdf]);
  assert.equal(minimal.system,"base");
  assert.equal(minimal.modelText,"今天练什么");
  assert.match(minimal.context,/"page": 10/);
  const note={kind:"note",source:"笔记",excerpt:"分段练习"};
  const files="\n\n[attached files]\n- /tmp/example.txt";
  assert.equal(project([pdf,note],files).modelText,"今天练什么"+selectionMarker+JSON.stringify([note])+files);
  assert.doesNotMatch(project([note]).context,/教材.pdf/);
});
