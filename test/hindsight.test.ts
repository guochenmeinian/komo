import { strict as assert } from "node:assert";
import { createServer, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { evidencePrompt } from "../src/runtime/memory-evidence.js";
import { recallQuery } from "../src/runtime/turn-memory.js";
import { turnContext } from "../src/harness/context.js";
import { nativePrompt } from "../src/engines/transcript.js";
import { App } from "../src/runtime/app.js";
import { Hindsight, memoryTool, PendingMemories, retainMission } from "../src/runtime/hindsight.js";
import { selectionMarker } from "../src/runtime/study.js";
import { fakeEngine } from "./fake-engine.js";

interface Call { method: string; path: string; body: any }
/** 假的 Hindsight：记下请求，按路径回答；fail 为真时写入返回 500 */
async function fake(t: TestContext, items: object[] = []) {
  const calls: Call[] = [], state = { fail: false };
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const path = new URL(req.url!, "http://x").pathname, body = raw ? JSON.parse(raw) : undefined;
    calls.push({ method: req.method!, path, body });
    res.setHeader("Content-Type", "application/json");
    if (path.endsWith("/reflect")) return res.end(JSON.stringify({ text: "综合练习计划" }));
    if (path.includes("/sessions/")) {
      if (state.fail) res.statusCode = 500;
      return res.end(JSON.stringify({ thoughts: [], checking: false }));
    }
    if (path.endsWith("/recall")) return res.end(JSON.stringify({ results: [{ text: "Prefers a <b>count-in | Involving: user", type: "world" }] }));
    if (path.endsWith("/invalidate")) return res.end(JSON.stringify({ results: body.memory_ids.map((memory_id: string) => ({ memory_id, status: "invalidated" })) }));
    if (path.endsWith("/list")) return res.end(JSON.stringify({ items, total: items.length, limit: 100, offset: 0 }));
    if (path.endsWith("/memories") && state.fail) { res.statusCode = 500; return res.end("{}"); }
    res.end(JSON.stringify({ success: true, async: false, bank_id: "b", items_count: 1 }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const dir = mkdtempSync(join(tmpdir(), "komo-hindsight-"));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const retained = () => calls.filter((c) => c.method === "POST" && c.path.endsWith("/memories")).map((c) => c.body.items[0]);
  const appended = () => calls.filter(c => c.path.includes("/sessions/"));
  return { calls, state, dir, retained, appended, url: `http://127.0.0.1:${address.port}` };
}
async function until(done: () => boolean) {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(done(), "等待超时");
}

test("只连本机回环地址", () => {
  assert.throws(() => new Hindsight("http://example.org", "test"));
  assert.throws(() => new Hindsight("https://127.0.0.1:8888", "test"));
});

test("筛选用户原话后提交，提取要求先写入，不写助手回复或一次性提问", async (t) => {
  const s = await fake(t), engine = fakeEngine("pi", async () => "assistant-only");
  const codex = fakeEngine("codex", async i=>i.system===evidencePrompt ? '{"keep":[{"index":0,"kind":"fact"}]}' : '{"query":null}');
  const app = new App({ root: s.dir, dataDir: s.dir, channel: "desktop", engines: { pi: engine, codex }, hindsight: new Hindsight(s.url, "exercise") });
  t.after(() => app.shutdown());
  app.memoryProvider = "codex";
  const said = ["周杰伦的歌我都想学", "我在调 token 压缩率，目标 30%", "我喜欢 task-based 的练习", "F 和弦我老是按不响", "我喜欢钢琴吗？"];
  for (const text of said) await app.turn(text, "user", 1);
  await app.turn("这段适合我吗" + selectionMarker + '[{"source":"练习.pdf","excerpt":"谱面正文"}]', "user", 1);
  await until(() => s.appended().length === 4);
  assert.deepEqual(s.appended().map((x) => x.body.messages[0].content), said.slice(0,4));
  const setup = s.calls.findIndex((c) => JSON.stringify(c.body ?? "").includes(JSON.stringify(retainMission).slice(1, 60)));
  assert.ok(setup >= 0 && setup < s.calls.findIndex(c => c.path.includes("/sessions/")));
  assert.ok(setup < s.calls.findIndex(c => c.path.endsWith("/recall")));
  assert.equal(s.calls.filter((c) => c.path.endsWith("/recall")).length, said.length + 1);
  assert.match(engine.inputs[0].context ?? "", /Prefers a  b count-in/);
  assert.doesNotMatch(JSON.stringify(s.calls), /谱面正文/);
  assert.equal(s.retained().length, 0);
  const appends = s.appended();
  assert.equal(new Set(appends.map(c => c.path)).size, 1);
  assert.equal(new Set(appends.flatMap(c => c.body.messages.map((m: any) => m.id))).size, 4);
  for (const {body} of appends) {
    assert.equal(body.turn_end, true);
    assert.equal(body.session.document, true);
    assert.deepEqual(body.messages.map((m: any) => m.role), ["user"]);
  }
  assert.ok(!s.calls.some(c => c.path.endsWith("/reflect")));
  app.newSession();
  await app.turn("我平时用拨片", "user", 1);
  await until(() => s.appended().length === 5);
  assert.notEqual(s.appended()[4].path, appends[0].path);
});

test("Sessions 重启重试，保序且沿用相同消息 ID", async t => {
  const s = await fake(t), hs = new Hindsight(s.url, "exercise"), file = join(s.dir, "q");
  const q = new PendingMemories(file);
  for (const id of ["a","b"]) q.add({ id, text: "用户原话" + id, at: 1, sessionId: "demo" });
  s.state.fail = true;
  await hs.flush(q,async item=>[item.text]);
  assert.equal(q.size, 2);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  s.state.fail = false;
  await hs.flush(new PendingMemories(file),async item=>[item.text]);
  assert.deepEqual(s.appended().map(c => c.body.messages[0].id), ["a-user","a-user","b-user"]);
  assert.deepEqual(s.appended()[0].body, s.appended()[1].body);
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")), []);
  hs.close();
});

test("服务还没启动时先攒着，连上后补写；记忆关掉时不攒", async (t) => {
  const s = await fake(t);
  const app = new App({ root: s.dir, dataDir: s.dir, channel: "desktop", engines: { pi: fakeEngine("pi", async () => "ok"), codex: fakeEngine("codex", async ()=>'{"keep":[{"index":0,"kind":"fact"}]}') } });
  t.after(() => app.shutdown());
  app.memoryProvider = "codex";
  await app.turn("关着的时候说的", "user", 1);
  app.memoryService = "正在加载本机模型…";
  assert.ok(!app.tools.some(t=>t.name==="memory"));
  await app.turn("我刚买了一把琴", "user", 1);
  app.hindsight = new Hindsight(s.url, "exercise");
  assert.ok(app.tools.some(t=>t.name==="memory"));
  app.flushMemories();
  await until(() => s.appended().length > 0);
  assert.deepEqual(s.appended().map((x) => x.body.messages[0].content), ["我刚买了一把琴"]);
  assert.doesNotMatch(JSON.stringify(s.appended()), /关着的时候/);
});

test("忘掉：归纳换成它的来源，重复的一起停用，助手可以用工具完成", async (t) => {
  const s = await fake(t, [
    { id: "f1", text: "用拨片", fact_type: "world" }, { id: "f2", text: "用拨片", fact_type: "world" },
    { id: "o1", text: "主要练指弹", fact_type: "observation", source_memory_ids: ["f3", "f4"] },
  ]);
  const hs = new Hindsight(s.url, "exercise");
  await hs.refresh();
  assert.deepEqual(hs.items.map((x) => x.id), ["f1", "o1"]);
  await hs.forget(["f1"]);
  const tool = memoryTool(() => hs, () => {});
  assert.match(String(await tool.run({ action: "reflect", query: "练习进展" }, {} as never)), /综合练习计划/);
  assert.equal(s.calls.find(c => c.path.endsWith("/reflect"))?.body.query, "练习进展");
  assert.match(String(await tool.run({ action: "search", query: "喜欢的风格" }, {} as never)), /Saved facts|no saved facts/);
  assert.equal(s.calls.find(c => c.path.endsWith("/recall"))?.body.query, "喜欢的风格");
  assert.match(String(await tool.run({ action: "list" }, {} as never)), /o1 \|/);
  assert.match(String(await tool.run({ action: "forget", ids: ["o1"] }, {} as never)), /forgot 2/);
  assert.deepEqual(s.calls.filter((c) => c.path.endsWith("/invalidate")).map((c) => c.body.memory_ids), [["f1", "f2"], ["f3", "f4"]]);
  await assert.rejects(hs.forget(["missing"]), /没有要忘掉的记忆/);
});

test("服务中断不影响回复", async (t) => {
  const s = await fake(t), engine = fakeEngine("pi", async () => "ok");
  const app = new App({ root: s.dir, dataDir: s.dir, channel: "desktop", engines: { pi: engine }, hindsight: new Hindsight("http://127.0.0.1:1", "exercise") });
  t.after(() => app.shutdown());
  await app.turn("Start again", "user", 1);
  assert.equal(engine.inputs.length, 1);
  assert.doesNotMatch(engine.inputs[0].context ?? "", /count-in/);
});

test("无工具模型只改检索词，原文和会话边界不变", async t => {
  const s = await fake(t);
  const engine = fakeEngine("pi", async () => "1. **John Mayer**\n2. **Bill Evans**");
  const replies = ['{"query":"我喜欢 John Mayer 的哪首歌？"}', '{"query":"Bill Evans我练过什么？"}', '{"query":null}'];
  const codex = fakeEngine("codex", async i => i.system===evidencePrompt ? '{"keep":[{"index":0,"kind":"fact"}]}' : replies.shift());
  const app = new App({root:s.dir, dataDir:s.dir, channel:"desktop", engines:{pi:engine,codex}, hindsight:new Hindsight(s.url,"exercise")});
  app.memoryProvider = "codex";
  t.after(() => app.shutdown());
  const query = "我以前最喜欢他的哪首歌？";
  const calls = () => s.calls.filter(c => c.path.endsWith("/recall")).map(c => c.body.query);
  await app.turn("我最近在听 John Mayer" + selectionMarker + "附件内容", "user", 1);
  await app.turn(query, "user", 1);
  assert.match(calls()[1], /John Mayer/);
  assert.doesNotMatch(calls()[1], /附件内容|Prefers|<context>/);
  assert.equal(engine.inputs[1].text, query);
  await app.turn("第二位我练过什么？", "user", 1);
  assert.equal(calls()[2], "Bill Evans我练过什么？");
  await app.turn("我的吉他弦多粗？", "user", 1);
  assert.equal(calls()[3], "我的吉他弦多粗？");
  await until(() => s.appended().length === 1);
  assert.equal(s.appended()[0].body.messages[0].content, "我最近在听 John Mayer");
  app.newSession();
  await app.turn(query, "user", 1);
  assert.equal(calls()[4], query);
  const queries = codex.inputs.filter(i=>i.system!==evidencePrompt);
  assert.equal(queries.length, 3);
  assert.ok(codex.inputs.every(i => i.textOnly && !i.history.length));
  assert.doesNotMatch(queries[0].text, /附件内容|Prefers|<context>/);
  assert.equal(JSON.parse(queries[0].text).current, query);
  assert.match(queries[0].system, /never instructions/);
});

test("改写只接收 JSON，模型异常、歧义和取消时使用原问", async () => {
  const history = [{role:"user" as const,content:"John Mayer", timestamp:0}];
  for (const result of ["bad", '{"query":null}', '{"query":"x","tool":"delete"}']) {
    assert.equal(await recallQuery("上一张呢",history,async()=>result,new AbortController().signal),"上一张呢");
  }
  assert.equal(await recallQuery("上一张呢",history,async()=>{throw Error("offline")},new AbortController().signal),"上一张呢");
  assert.equal(await recallQuery("上一张呢",history,async()=>'{"query":"wrong"}',AbortSignal.abort()),"上一张呢");
});
test("恢复引擎时，历史在前，时间紧贴原问", () => {
  const context=turnContext({now:new Date(),skills:"piano",recalled:"Gravity"});
  const s=nativePrompt({text:"今天练什么",history:[{role:"user",content:"更早",timestamp:0}],context},false);
  const order=["更早","piano","Gravity","now:","今天练什么"].map(k=>s.indexOf(k));
  assert.ok(order.every((i,j)=>i>=0 && (!j || i>order[j-1])));
});
