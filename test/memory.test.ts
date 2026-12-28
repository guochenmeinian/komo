/** 记忆：文件写在 test/.tmp-*（跑完删掉），模型用 faux。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, type Context } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { MemoryInjector, stripContext, turnContext, userTextsOf } from "../src/harness/context.js";
import { archiveRecall, recall, search } from "../src/memory/recall.js";
import { extractMemories, quoteFound } from "../src/memory/capture.js";
import { Memory } from "../src/memory/store.js";
import { memoryTools } from "../src/memory/tools.js";
import { findTools, listedTools, unwrapCall } from "../src/mcp/agents/bridge.js";
import { Type } from "@earendil-works/pi-ai";
import type { Brain } from "../src/harness/model.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";

const TMP = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".tmp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const newMemory = () => new Memory(join(TMP, `m${++n}`));
const DAY = new Date("2026-12-14T08:00:00Z");

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

test("MEMORY.md：OMB 的条目格式；supersede 进归档；topic 单独成文件；旧格式自动迁移", () => {
  const mem = newMemory();
  mem.append("用户叫阿明", { session: "a5e6bb8b" }, DAY);
  mem.append("用户周五有考试", { until: "2099-01-01" }, DAY);
  assert.equal(mem.append("用户叫阿明", {}, DAY), null);
  assert.equal(readFileSync(mem.file, "utf8"), "# komo memory\n\n- 2026-12-14 · from a5e6bb8b · 用户叫阿明\n- 2026-12-14 · 用户周五有考试 · until 2099-01-01\n");
  mem.supersede("阿明", "用户希望被叫小明", {}, DAY);
  assert.match(readFileSync(mem.archive, "utf8"), /用户叫阿明 · superseded 2026-12-14 by: 用户希望被叫小明/);
  mem.append("用户爱吃川菜", { topic: "food", meta: { aliases: ["餐厅", "吃饭"] } }, DAY);
  assert.deepEqual(mem.facts.map((f) => f.text), ["用户周五有考试", "用户希望被叫小明"]);
  assert.match(mem.block(), /food · 用户爱吃川菜/);
  assert.equal(mem.forget("川菜").length, 1);

  const old = newMemory();
  writeFileSync(old.file, '# komo memory\n\n- m1 [2026-12-01] 用户喜欢跑步 ← "我喜欢跑步" (abcd1234)\n');
  assert.deepEqual(new Memory(old.dir).facts.map((f) => [f.text, f.session]), [["用户喜欢跑步", "abcd1234"]]);
});

test("界面列出的记忆包含主题笔记，过期的不列", () => {
  const dir = mkdtempSync(join(tmpdir(), "komo-mem-all-"));
  try {
    const mem = new Memory(dir);
    mem.append("用户叫阿明");
    mem.append("用户对花生过敏", { topic: "food", meta: { title: "饮食" } });
    mem.append("用户在减肥", { topic: "food", until: "2020-01-01" });
    assert.deepEqual(mem.all.map((f) => [f.text, f.topic]), [["用户叫阿明", undefined], ["用户对花生过敏", "饮食"]]);
    assert.match(mem.block(), /food · 用户对花生过敏/, "不多时整条进上下文");
    for (let i = 0; i < 300; i++) mem.append(`用户做过的第 ${i} 道菜是编号 ${i} 的家常菜`, { topic: "food" });
    assert.doesNotMatch(mem.block(), /花生过敏/, "太多时只放目录");
    assert.match(mem.block(), /- food: 饮食/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("召回：提到主题别名就带上整篇；别的会话按词命中，编号带日期", () => {
  const mem = newMemory();
  mem.append("用户爱吃川菜", { topic: "food", meta: { aliases: ["餐厅"] } }, DAY);
  const docs = [{ source: "s1", id: "e1", text: "user: 帮我看看 komo 的 admission 逻辑", at: 1 }];
  const r = recall(mem, "附近有什么餐厅推荐", () => docs)!;
  assert.match(r, /^Recalled for this message/);
  assert.match(r, /\[1\] memory\/food\.md \(.*\): .*用户爱吃川菜/);
  assert.match(r, /\[end of recalled passages — the message follows\]$/);
  assert.equal(search("admission logic", docs).length, 1);
  assert.match(recall(mem, "admission 在哪个文件", () => docs)!, /conversation s1/);
  assert.equal(recall(mem, "好的", () => docs), undefined);
});

test("memory_update / session_search 工具", async () => {
  const mem = newMemory();
  const tools = memoryTools({ memory: mem, sessionId: () => "s1", conversations: () => [{ id: "s0", messages: [{ id: "e1", ts: 5, role: "user", text: "pricing audit broken links" }] }] });
  const run = (name: string, args: object) => tools.find((t) => t.name === name)!.run(args as never, { now: () => DAY });
  assert.equal(await run("memory_update", { action: "append", text: "用户叫阿明" }), "saved to MEMORY.md");
  await assert.rejects(async () => run("memory_update", { action: "remove", old_text: "不存在" }), /no memory entry/);
  assert.match(await run("session_search", { query: "pricing audit" }), /thread_id=s0 message_id=e1/);
  assert.match(await run("session_search", { thread_id: "s0", message_id: "e1" }), /pricing audit broken links/);
});

test("原话检查：去掉空白后必须是用户某句话的子串", () => {
  assert.ok(quoteFound("对花生 过敏", ["我对花生过敏，别推荐花生酱"]));
  assert.ok(!quoteFound("我对坚果过敏", ["我对花生过敏"]));
});

test("轮后抽取：证据对不上被拒，低置信度跳过，topic 和 until 生效；Langfuse 里是 memory > generation", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const mem = newMemory();
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(ctx) => {
      seen = ctx;
      return fauxAssistantMessage(JSON.stringify([
        { text: "用户搬到了上海", evidence: "搬到上海了", confidence: 0.9 },
        { text: "用户养了一只猫", evidence: "我家有只猫", confidence: 0.9 },
        { text: "用户可能喜欢公园", evidence: "公园", confidence: 0.3 },
        { text: "用户下周五要考试", evidence: "下周五考试", until: "2099-01-01", topic: "school", confidence: 0.8 },
      ]));
    }]);
    const events = await extractMemories({ brain, memory: mem, turns: [{ user: "我上个月搬到上海了，下周五考试，帮我找找附近的公园", reply: "好的" }], sessionId: "cli:s9", now: DAY });
    assert.match(String(seen!.messages[0].content), /Today is 2026-12-14/);
    assert.deepEqual(events.map((e) => e.type), ["added", "rejected", "added"]);
    assert.deepEqual(mem.facts.map((f) => [f.text, f.session]), [["用户搬到了上海", "s9"]]);
    assert.match(readFileSync(join(mem.dir, "school.md"), "utf8"), /用户下周五要考试 · until 2099-01-01/);
    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.name === "memory")!;
    assert.deepEqual([root.attributes["komo.memory.added"], root.attributes["komo.memory.rejected"]], [2, 1]);
  } finally {
    await shutdownTracing();
  }
});

test("记忆只在变了的时候放进 <context>；召回段落跟在后面；去掉 <context> 后只剩用户原话", () => {
  const mem = newMemory();
  const inj = new MemoryInjector(mem);
  assert.equal(inj.next(), "(empty)");
  assert.equal(inj.next(), undefined);
  mem.append("用户叫阿明", {}, DAY);
  assert.equal(inj.next(), "- 2026-12-14 · 用户叫阿明");
  const ctx = turnContext({ now: DAY, memory: mem.block(), recalled: "[memory/food.md] x" });
  assert.match(ctx, /^<context>\nnow: 2026-12-14 周一 16:00:00 UTC\+8\nmemory \(updated[^\n]*\n- 2026-12-14 · 用户叫阿明\n\[memory\/food\.md\] x\n<\/context>$/);
  assert.equal(stripContext(`${ctx}\n帮我订餐`), "帮我订餐");
  assert.deepEqual(userTextsOf([{ role: "user", content: `${ctx}\n帮我订餐`, timestamp: 1 }]), ["帮我订餐"]);
});

test("归档召回要稀有词：两个常用词碰上旧条目不算，少见的词才召回", () => {
  const doc = (i: number, text: string) => ({ source: "memory/archive.md", id: String(i), text, at: i });
  const archive = [
    ...Array.from({ length: 30 }, (_, i) => doc(i, `项目周会 ${i}：项目内容已更新`)),
    doc(40, "机器人项目的 MQTT broker 地址是 10.0.0.8"),
    doc(41, "~~住在 Porto~~ · superseded 2026-11-02"),
  ];
  assert.deepEqual(archiveRecall("讲讲这个项目内容", archive), []);
  assert.deepEqual(archiveRecall("MQTT broker 地址是多少", archive).map((d) => d.id), ["40"]);
  assert.deepEqual(archiveRecall("Porto", archive), []);
});

test("工具桥：MCP 工具太大时只列 find_tool / use_tool，按词找到，use_tool 拆成真正的工具", () => {
  const big = (name: string, description: string) => ({ name, description: description + " x".repeat(6000), source: "mcp:notion", parameters: Type.Object({}), run: () => name });
  const tools = [{ name: "memory_update", description: "m", parameters: Type.Object({}), run: () => "" }, big("notion__create-pages", "Create pages"), big("notion__search", "Search the workspace")];
  assert.deepEqual(listedTools(tools).map((t) => t.name), ["memory_update", "find_tool", "use_tool"]);
  assert.deepEqual(listedTools(tools.slice(0, 1)).map((t) => t.name), ["memory_update"]);
  assert.equal(JSON.parse(findTools(tools.slice(1), "create a page")).matches[0].name, "notion__create-pages");
  assert.deepEqual(unwrapCall("use_tool", { name: "notion__search", arguments: { q: 1 } }), { name: "notion__search", args: { q: 1 } });
  assert.throws(() => unwrapCall("use_tool", {}), /needs/);
});

test("双字中文关键词命中一个二元组就能找回", () => {
  const docs = [{ source: "session", id: "1", text: "今天练吉他" }];
  assert.equal(search("吉他", docs).length, 1);
  assert.equal(search("钢琴", docs).length, 0);
});
