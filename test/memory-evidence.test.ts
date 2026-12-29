import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { userClauses, evidenceInput, verifiedClauses, selectEvidence } from "../src/runtime/memory-evidence.js";
import { memoryBank, memoryQueueFile, groupMemories, plain, memoryTool, Hindsight, PendingMemories } from "../src/runtime/hindsight.js";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// @ts-expect-error The desktop renderer is plain JavaScript.
import { request } from "../electron/renderer/solo-brief.js";

test("不把一次性请求、复述、选区或凭据变成用户画像", () => {
  for (const text of ["讲讲内容","给我讲讲和弦进行","你都知道我些什么","我最近在干嘛你知道吗",
    "给第 5–12 小节写一段 solo，写进吉他谱。难度：简单。",
    ...[undefined, {from:3,to:3}, {from:5,to:12}].map(range =>
      request({range,style:"mine",level:"easy",extra:"多留空拍"})),
    "我喜欢钢琴吗？", "我喜欢爵士，密码是 xyz", "2"]) assert.deepEqual(userClauses(text),[]);
  assert.deepEqual(userClauses("<context>\n我喜欢摇滚\n</context>\n我不喜欢摇滚。讲讲内容\n\n[komo selection]\n参考文本"),["我不喜欢摇滚"]);
  const current = evidenceInput("吉他/键盘怎么练这种风格", [fauxAssistantMessage("建议你练闷音和 9 和弦")]);
  assert.equal(current,undefined);
});

test("只采纳用户原句和可核对的指代，不采纳自由生成的事实", async () => {
  const input = evidenceInput("我要练第二种", [fauxAssistantMessage("1. Funk 2. Blues")])!;
  const select = (anchor:string) => verifiedClauses(input,{keep:[{index:0,kind:"goal",anchor}]});
  assert.deepEqual(select("Blues"),["我要练Blues"]);
  assert.deepEqual(select("Rock"),[]);
  assert.deepEqual(select("Funk"),[]);
  assert.deepEqual(select(""),[]);
  assert.deepEqual(verifiedClauses({text:"我不喜欢扫弦"}, {keep:[{index:0,kind:"preference",text:"我喜欢扫弦"},{index:3,kind:"fact"}]}),["我不喜欢扫弦"]);
  const signal = new AbortController().signal;
  await assert.rejects(selectEvidence(input,async()=>"bad json",signal));
  assert.deepEqual(await selectEvidence(input,async()=>'{"keep":[]}',signal),[]);
});

test("清理元数据后折叠归纳的来源，多个来源仍可查看", () => {
  const text = "用户喜欢爵士";
  assert.equal(plain(text+" | When: 2026-12-29 | Where: x | Involving: user"),text);
  assert.equal(plain(text+" | Where: x"),text);
  assert.equal(plain("A | B"),"A | B");
  const fact = {text, date:"2026-12-29",topic:"记忆",sources:[],id:"f",sessionId:"1234abcd"};
  const obs = {...fact,topic:"归纳",id:"o",sources:["f"]};
  const rows = groupMemories([fact,obs,{...fact,id:"dup"},{...fact,id:"u",text:"另一条"}]);
  assert.deepEqual(rows.map(r=>r.id),["o","u"]);
  assert.equal(rows[0].evidence?.[0].sessionId,fact.sessionId);
});

test("离线时旧工具引用提示跳过，不能误报遗忘成功", async () => {
  const tool = memoryTool(()=>undefined,()=>assert.fail());
  assert.match(String(await tool.run({action:"search",query:"风格"},{} as never)), /Do not retry/);
  await assert.rejects(Promise.resolve(tool.run({action:"forget",ids:["x"]},{} as never)),/未执行遗忘/);
});

test("过滤旧队列中的助手回复，模型故障不提交，重试沿用已验证的用户陈述", async t => {
  const dir = mkdtempSync(join(tmpdir(),"komo-evidence-"));
  const file = join(dir,"q");
  const hs = new Hindsight("http://127.0.0.1:8888","isolated");
  t.after(()=>{ hs.close();rmSync(dir,{recursive:true,force:true}); });
  const q = new PendingMemories(file);
  const old = {id:"x",at:1,text:"我喜欢指弹",reply:"助手建议练扫弦",sessionId:"1234abcd"};
  q.add(old);
  const messages: string[] = [];
  t.mock.method(globalThis,"fetch",async (url: string | Request | URL, init?:RequestInit)=>{
    const request = new Request(url,init);
    if (request.url.includes("/sessions/")) {
      messages.push(await request.text());
      if (messages.length===1) return new Response("{}",{status:500});
      return Response.json({thoughts:[]});
    }
    return Response.json({bank_id:"isolated",success:true});
  });
  await hs.flush(q,async()=>{ throw Error("offline"); });
  assert.equal(q.size,1);
  assert.equal(messages.length,0);
  await hs.flush(q,async input=>[input.text]);
  assert.equal(messages.length,1);
  assert.equal(q.size,1);
  await hs.flush(new PendingMemories(file),async()=>assert.fail());
  assert.equal(messages[0],messages[1]);
  assert.doesNotMatch(messages[0],/扫弦/);
  assert.equal(JSON.parse(messages[0]).messages.length,1);
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")),[]);
});

test("重建的库与旧队列隔离，可以显式切回，不会混用待处理消息", t => {
  const dir = mkdtempSync(join(tmpdir(),"komo-banks-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  assert.equal(memoryBank(dir,{}),"komo");
  writeFileSync(join(dir,"memory-bank.txt"),"reviewed\n");
  assert.equal(memoryBank(dir,{}),"reviewed");
  assert.equal(memoryBank(dir,{KOMO_HINDSIGHT_BANK:"komo"}),"komo");
  assert.notEqual(memoryQueueFile(dir,"komo"),memoryQueueFile(dir,"reviewed"));
  const input = evidenceInput("想练这种风格要怎么做",[fauxAssistantMessage("可以试试 Funk 风格")])!;
  assert.deepEqual(verifiedClauses(input,{keep:[{index:0,kind:"goal",anchor:"Funk"}]}),["想练Funk 风格"]);
});
