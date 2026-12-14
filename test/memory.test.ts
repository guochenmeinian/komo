/** v3：记忆。文件写在 test/.tmp-*（跑完删掉），模型用 faux。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { MemoryInjector, stripContext, turnContext, userTextsOf } from "../src/context.js";
import { runTurn } from "../src/loop.js";
import { extractMemories, Memory, memoryTools, quoteFound, type MemoryEvent } from "../src/memory.js";
import type { Brain } from "../src/model.js";
import { initTracing, shutdownTracing } from "../src/trace.js";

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

test("MEMORY.md：一条一行，重新加载一样；id 递增；忘掉的进 archive.md；手改文件也认", () => {
  const mem = newMemory();
  mem.add({ text: "用户叫阿明", quote: "我叫阿明", session: "a5e6bb8b" }, DAY);
  mem.add({ text: "用户对花生过敏", quote: "我对花生过敏" }, DAY);
  assert.equal(readFileSync(mem.file, "utf8"), '# komo memory\n\n- m1 [2026-12-14] 用户叫阿明 ← "我叫阿明" (a5e6bb8b)\n- m2 [2026-12-14] 用户对花生过敏 ← "我对花生过敏"\n');
  assert.equal(mem.add({ text: "用户叫阿明", quote: "我叫阿明" }).id, "m1"); // 重复的不加
  mem.forget("m1", "用户改名了", DAY);
  assert.match(readFileSync(mem.archive, "utf8"), /^- m1 \[2026-12-14\] 用户叫阿明 .* ✗ 2026-12-14 用户改名了\n$/);
  assert.equal(mem.add({ text: "用户住在上海", quote: "我住上海" }, DAY).id, "m3"); // id 不复用
  writeFileSync(mem.file, `${readFileSync(mem.file, "utf8")}这一行格式不对\n- m9 [2026-12-01] 用户喜欢跑步 ← "我喜欢跑步"\n`);
  assert.deepEqual(new Memory(mem.dir).facts.map((f) => f.id), ["m2", "m3", "m9"]);
});

test("原话检查：去掉空白后必须是用户某句话的子串", () => {
  assert.ok(quoteFound("对花生 过敏", ["我对花生过敏，别推荐花生酱"]));
  assert.ok(!quoteFound("我对坚果过敏", ["我对花生过敏"]));
  assert.ok(!quoteFound("我", ["我对花生过敏"]));
});

test("remember 工具：原话对得上才记；对不上作为错误交回模型；replaces 替换旧的", async () => {
  const mem = newMemory();
  const events: MemoryEvent[] = [];
  const tools = memoryTools({ memory: mem, userTexts: () => ["我叫阿明，以后叫我小明就行"], sessionId: () => "s1", onChange: (e) => events.push(e) });
  const { brain, faux } = fakeBrain();
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("remember", { fact: "用户叫阿明", quote: "我叫阿明" }, { id: "r1" }),
      fauxToolCall("remember", { fact: "用户是程序员", quote: "我是程序员" }, { id: "r2" }),
    ], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("remember", { fact: "用户希望被叫小明", quote: "以后叫我小明", replaces: "m1" }, { id: "r3" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("记住了。"),
  ]);
  const r = await runTurn({ brain, system: "s", history: [], user: "x", tools });
  const results = r.messages.filter((m) => m.role === "toolResult");
  assert.deepEqual(results.map((m) => m.isError), [false, true, false]);
  assert.deepEqual(mem.facts.map((f) => [f.id, f.text, f.session]), [["m2", "用户希望被叫小明", "s1"]]);
  assert.deepEqual(events.map((e) => e.type), ["added", "rejected", "added"]);
  assert.match(readFileSync(mem.archive, "utf8"), /replaced by: 用户希望被叫小明/);
});

test("轮后抽取：编的原话被拒，重复的跳过，replaces 生效；Langfuse 里是 memory > generation", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const mem = newMemory();
    mem.add({ text: "用户住在北京", quote: "我住北京" }, DAY);
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(ctx) => {
      seen = ctx;
      return fauxAssistantMessage('好的：\n{"facts":[' +
        '{"text":"用户搬到了上海","quote":"我上个月搬到上海了","replaces":"m1"},' +
        '{"text":"用户养了一只猫","quote":"我家有只猫"},' +
        '{"text":"用户住在北京","quote":"我住北京"}]}');
    }]);
    const events = await extractMemories({ brain, memory: mem, user: "我上个月搬到上海了，帮我找找附近的公园", reply: "好的……", sessionId: "cli:s9" });
    assert.ok(String(seen!.messages[0].content).includes("- m1 [2026-12-14] 用户住在北京"));
    assert.deepEqual(events.map((e) => e.type), ["added", "rejected"]);
    assert.deepEqual(mem.facts.map((f) => [f.id, f.text, f.session]), [["m2", "用户搬到了上海", "s9"]]);

    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.name === "memory")!;
    assert.deepEqual([root.attributes["komo.memory.added"], root.attributes["komo.memory.rejected"], root.attributes["langfuse.session.id"]], [1, 1, "cli:s9"]);
    assert.deepEqual(spans.filter((s) => s.parentSpanContext?.spanId === root.spanContext().spanId).map((s) => s.name), ["generation"]);
  } finally {
    await shutdownTracing();
  }
});

test("模型不按格式回答：什么都不记，不报错", async () => {
  const mem = newMemory();
  const { brain, faux } = fakeBrain();
  faux.setResponses([fauxAssistantMessage("没有值得记的。")]);
  assert.deepEqual(await extractMemories({ brain, memory: mem, user: "今天天气不错", reply: "是的" }), []);
});

test("记忆只在变了的时候放进 <context>；去掉 <context> 后只剩用户原话", () => {
  const mem = newMemory();
  const inj = new MemoryInjector(mem);
  assert.equal(inj.next(), "(empty)");  // 第一次
  assert.equal(inj.next(), undefined);  // 没变
  mem.add({ text: "用户叫阿明", quote: "我叫阿明" }, DAY);
  assert.equal(inj.next(), "- m1 [2026-12-14] 用户叫阿明");
  assert.equal(inj.next(), undefined);
  inj.reset();                           // 折叠后
  assert.ok(inj.next());

  const ctx = turnContext({ now: DAY, memory: mem.block() });
  assert.equal(ctx, "<context>\nnow: 2026-12-14 周一 16:00 Asia/Shanghai\nmemory (updated; replaces any earlier memory list):\n- m1 [2026-12-14] 用户叫阿明\n</context>");
  assert.equal(stripContext(`${ctx}\n帮我订餐`), "帮我订餐");
  // 记忆块里的字不能被当成用户原话
  const texts = userTextsOf([{ role: "user", content: `${ctx}\n帮我订餐`, timestamp: 1 }]);
  assert.deepEqual(texts, ["帮我订餐"]);
  assert.ok(!quoteFound("用户叫阿明", texts));
});

test("运行中记忆目录被挪走：下次写入时补建目录，不报错", () => {
  const mem = newMemory();
  mem.add({ text: "用户喜欢喝茶", quote: "喜欢喝茶" }, DAY);
  rmSync(mem.dir, { recursive: true });
  assert.equal(mem.add({ text: "用户住在杭州", quote: "住在杭州" }, DAY).id, "m1");
  assert.ok(readFileSync(mem.file, "utf8").includes("用户住在杭州"));
});
