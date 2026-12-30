import assert from "node:assert/strict";
import { test } from "node:test";
import { musicDesk, type DeskEvent } from "../src/music/desk.js";

test("桌面工具按请求匹配异步回复，取消后忽略迟到消息", async () => {
  const desk=musicDesk(), events:DeskEvent[]=[];
  desk.connect(e=>events.push(e));
  const tools = desk.tools(()=>"session-A");
  const [read,search,open,write] = ["score_read","ireal_search","practice_open","chart_write"].map(name=>tools.find(t=>t.name===name)!);
  const ctx={now:()=>new Date()};
  const a=read!.run({page:2},ctx), b=search!.run({query:"练习"},ctx);
  assert.equal(events[0]!.sessionId,"session-A");
  assert.equal(events[0]!.args.page,2);
  desk.reply(events[1]!.request,"picker");
  desk.reply(events[0]!.request,"excerpt");
  assert.deepEqual(await Promise.all([a,b]),["excerpt","picker"]);
  const controller=new AbortController();
  const c=Promise.resolve(open!.run({from:3,to:6},{...ctx,signal:controller.signal}));
  controller.abort();
  desk.reply(events[2]!.request,"too late");
  await assert.rejects(c,/取消/);
  const d=write!.run({bars:[{bar:5,notes:[{beat:1,string:2,fret:5}]}]},ctx);
  assert.equal(events[3]!.action,"write");
  desk.reply(events[3]!.request,null,"按不到");
  await assert.rejects(Promise.resolve(d),/按不到/);
  desk.close();
});

test("长选区只调一次工具，按 16 小节分页，乱序返回仍按原顺序合并", async () => {
  const desk = musicDesk(), events: DeskEvent[] = [];
  desk.connect(e => events.push(e));
  const [read] = desk.tools(() => "session");
  const ctx = {now:()=>new Date()};
  const result = read.run({from:3,to:22},ctx);
  assert.deepEqual(events.map(e=>e.args), [{from:3,to:18},{from:19,to:22}]);
  for (const e of events.reverse()) {
    const {from, to} = e.args as {from:number;to:number};
    desk.reply(e.request, JSON.stringify({source:"demo", totalBars:22, bars:Array.from({length:to-from+1},(_,i)=>i+from)}));
  }
  assert.deepEqual(JSON.parse(String(await result)).bars,Array.from({length:20},(_,i)=>i+3));
  await assert.rejects(Promise.resolve(read.run({from:33,to:1},ctx)),/结束/);
  assert.equal(events.length,2);
  const fail = read.run({from:1,to:32},ctx);
  desk.reply(events[2].request, null, "谱面已切换");
  desk.reply(events[3].request, "{}");
  await assert.rejects(Promise.resolve(fail), /切换/);
  desk.close();
});

test("按完整小节分页，支持超过 32 小节的选区和继续读取",async()=>{
  const desk=musicDesk(), ctx={now:()=>new Date()};
  const [read]=desk.tools(()=>"s");
  desk.connect(e=>{
    const {from,to,detail}=e.args as {from:number;to:number;detail:string};
    const bars=Array.from({length:to-from+1},(_,i)=>({bar:from+i,data:detail==="full"?"x".repeat(1300):"C"}));
    desk.reply(e.request,JSON.stringify({source:"chart",revision:"v1",totalBars:80,bars}));
  });
  const all=JSON.parse(await read.run({from:1,to:80,detail:"harmony"},ctx));
  assert.equal(all.bars.length,80);
  let next=1;
  while(next<=80) {
    const page=JSON.parse(await read.run({from:next,to:80,detail:"full"},ctx));
    assert.equal(page.bars[0].bar,next);
    next+=page.bars.length;
    assert.equal(page.next_from,next<=80?next:undefined);
  }
  assert.equal(next,81);
  desk.close();
});
