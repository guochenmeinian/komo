import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { said } from "../src/runtime/memory-coordinator.js";
import { memoryBank, memoryQueueFile, groupMemories, plain, memoryTool, Hindsight, PendingMemories } from "../src/runtime/hindsight.js";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("用户的原话整句交给 Hindsight，不按内容筛；只去掉界面加的部分和密钥", () => {
  const reply = fauxAssistantMessage("1. Funk 2. Blues");
  for (const text of ["给我来个 pink floyd 风格的", "这个旋律还是好土啊 写点funk的出来呢", "有没有推荐的键盘手"]) assert.deepEqual(said([text], []), { text });
  assert.deepEqual(said(["<context>\n我喜欢摇滚\n</context>\n我不喜欢摇滚。讲讲内容\n\n[komo selection]\n参考文本", "慢一点"], []), { text:"我不喜欢摇滚。讲讲内容\n慢一点" });
  assert.deepEqual(said(["我要练第二种"], [reply]), { text:"我要练第二种", previous:"1. Funk 2. Blues" });
  assert.equal(said(["我喜欢爵士，密码是 xyz"], []), undefined);
  assert.equal(said(["\n\n[komo selection]\n参考文本"], []), undefined);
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

test("写入失败留在队列里原样重试，助手的回答只作为指代的说明", async t => {
  const dir = mkdtempSync(join(tmpdir(),"komo-evidence-"));
  const file = join(dir,"q");
  const hs = new Hindsight("http://127.0.0.1:8888","isolated");
  t.after(()=>{ hs.close();rmSync(dir,{recursive:true,force:true}); });
  const q = new PendingMemories(file);
  const old = {id:"x",at:1,text:"我喜欢第二种",previous:"1. 扫弦 2. 指弹",reply:"助手建议练扫弦",sessionId:"1234abcd"};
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
  await hs.flush(q);
  assert.equal(messages.length,1);
  assert.equal(q.size,1);
  await hs.flush(new PendingMemories(file));
  assert.equal(messages[0],messages[1]);
  assert.match(messages[0],/Assistant said before:\\n1\. 扫弦 2\. 指弹\\n\\nUser said:\\n我喜欢第二种/);
  assert.doesNotMatch(messages[0],/助手建议/);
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
});
