import { opening } from "../src/runtime/title.js";
import { history, searchSessions } from "../src/runtime/views.js";
/** v2：会话存盘、可变段、折叠。模型用 faux，会话文件写在 test/.tmp-*（跑完删掉）。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type AssistantMessage, type Context, type Message } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { compact, compactionSettings, contextTokens, estimateMessages, findCut } from "../src/harness/compact.js";
import { turnContext } from "../src/harness/context.js";
import { runTurn } from "../src/harness/loop.js";
import type { Brain } from "../src/harness/model.js";
import { brainFrom } from "../src/harness/model.js";
import { contextWindowFor } from "../src/harness/model-window.js";
import { SessionStore } from "../src/runtime/session.js";
import { BUILTIN_TOOLS } from "../src/tools/tool.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";
import { SUMMARY_HEADER } from "../src/harness/history.js";

const TMP = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".tmp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const newStore = () => new SessionStore(join(TMP, `s${++n}`));

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

const u = (text: string): Message => ({ role: "user", content: text, timestamp: 1 });
const a = (text: string): AssistantMessage => fauxAssistantMessage(text);
const call = (id: string): AssistantMessage => fauxAssistantMessage([fauxToolCall("calculate", { expression: "1+1" }, { id })], { stopReason: "toolUse" });
const res = (id: string, text = "2"): Message => ({ role: "toolResult", toolCallId: id, toolName: "calculate", content: [{ type: "text", text }], isError: false, timestamp: 1 });
const long = (k: number) => "很长的一句话。".repeat(k);

/** 三轮对话，第一轮带一次工具调用；每轮大约 k*7 token */
const threeTurns = (k = 50): Message[] => [
  u(`第一个问题 ${long(k)}`), call("c1"), res("c1"), a(`第一个回答 ${long(k)}`),
  u(`第二个问题 ${long(k)}`), a(`第二个回答 ${long(k)}`),
  u("第三个问题"), a("第三个回答"),
];

test("会话存盘：追加写 JSONL，重新打开内容一样；latest 是最近写的", () => {
  const store = newStore();
  const s = store.create("m");
  s.appendMessages([u("你好"), a("你好！")]);
  const lines = readFileSync(s.file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.type, l.id]), [["meta", s.id], ["message", "m1"], ["message", "m2"]]);
  const again = store.open(s.id);
  assert.deepEqual(again.view().messages, JSON.parse(JSON.stringify(s.view().messages))); // undefined 字段存盘后会消失
  again.appendMessages([u("再见")]);
  const ids = store.latest()!.entries.map((e) => e.id);
  assert.deepEqual(ids.slice(1), ["m1", "m2", "m3"]); // 重新打开后接着编号
  assert.equal(store.latest()!.messageCount, 3);
  assert.throws(() => store.open("nope"), /没有这个会话/);
});

test("切点只落在用户消息上，最后一轮整轮保留；全部不到 keepTokens 就不折", () => {
  const ms = threeTurns();
  assert.equal(findCut(ms, 1), 6);                       // 预算很小：只留第三轮
  assert.equal(findCut(ms, estimateMessages(ms.slice(5))), 4); // 攒够时落在第 5 条（a），往前找到第二轮的用户消息
  assert.equal(findCut(ms, 1_000_000), -1);
  for (let k = 1; k < 2000; k += 37) {
    const c = findCut(ms, k);
    assert.ok(c === -1 || ms[c].role === "user", `keep=${k} cut=${c}`);
  }
});

test("折叠：较早的消息变成摘要，原始消息还在文件里；view = 摘要 + 保留的原文；trace 是 compact > generation", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(ctx) => { seen = ctx; return a("## Goal\n- 回答三个问题\n## Progress\n- 前两个答完了"); }]);
    const s = newStore().create();
    s.appendMessages(threeTurns());
    const before = s.view();
    const r = await compact({ brain, session: s, settings: { triggerTokens: 10, keepTokens: 1 }, sessionId: "cli:t" });
    assert.equal(r.status, "done");
    const input = String(seen!.messages[0].content);
    assert.ok(input.includes("[tool calculate]") && input.includes("第二个问题") && !input.includes("第三个问题"), input);

    const v = s.view();
    assert.equal(s.messageCount, 8);
    assert.equal(v.kept.length, 2);
    assert.ok(String(v.messages[0].content).startsWith(`${SUMMARY_HEADER}\n## Goal`));
    assert.deepEqual(v.messages.slice(1), before.messages.slice(6));
    assert.equal(v.answeredSinceCompaction, false);
    assert.ok(r.status === "done" && r.tokensAfter < r.tokensBefore);

    const spans = exporter.getFinishedSpans();
    const root = spans.find((x) => x.name === "compact")!;
    assert.equal(root.attributes["langfuse.session.id"], "cli:t");
    assert.deepEqual(spans.filter((x) => x.parentSpanContext?.spanId === root.spanContext().spanId).map((x) => x.name), ["generation"]);
  } finally {
    await shutdownTracing();
  }
});

test("再折一次：上一次的摘要也交给模型合并", async () => {
  const { brain, faux } = fakeBrain();
  const inputs: string[] = [];
  faux.setResponses([
    (ctx) => { inputs.push(String(ctx.messages[0].content)); return a("摘要一"); },
    (ctx) => { inputs.push(String(ctx.messages[0].content)); return a("摘要二"); },
  ]);
  const s = newStore().create();
  s.appendMessages(threeTurns());
  await compact({ brain, session: s, settings: { triggerTokens: 0, keepTokens: 1 } });
  s.appendMessages([u(`第四个问题 ${long(50)}`), a("第四个回答")]);
  const r = await compact({ brain, session: s, settings: { triggerTokens: 0, keepTokens: 1 } });
  assert.equal(r.status, "done");
  assert.ok(inputs[1].includes(`${SUMMARY_HEADER}\n摘要一`) && inputs[1].includes("第三个问题"), inputs[1]);
  assert.equal(String(s.view().messages[0].content), `${SUMMARY_HEADER}\n摘要二`);
  assert.equal(s.view().kept.length, 2);
});

test("保护：没超过阈值不折；摘要比原文还长就不存", async () => {
  const { brain, faux } = fakeBrain();
  const s = newStore().create();
  s.appendMessages(threeTurns(5));
  const r1 = await compact({ brain, session: s, settings: { triggerTokens: 1_000_000, keepTokens: 1 } });
  assert.deepEqual([r1.status, r1.status === "skipped" && r1.reason], ["skipped", "under threshold"]);
  faux.setResponses([a(long(500))]);
  const r2 = await compact({ brain, session: s, settings: { triggerTokens: 0, keepTokens: 1 } });
  assert.deepEqual([r2.status, r2.status === "skipped" && r2.reason], ["skipped", "summary not smaller"]);
  assert.equal(s.view().compaction, undefined);
});

test("上下文大小：有模型回复就用它的真实用量，刚折叠完只能估", async () => {
  const s = newStore().create();
  const reply = { ...a("好"), usage: { input: 300, cacheRead: 1200, cacheWrite: 0, output: 20, totalTokens: 1520, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
  s.appendMessages([u("问题"), reply]);
  assert.equal(contextTokens(s.view()), 1520);
  s.appendCompaction({ summary: "摘要", firstKeptId: "m2", tokensBefore: 1520, tokensAfter: 10 });
  assert.equal(contextTokens(s.view()), estimateMessages(s.view().messages));
});

test("可变段：<context> 拼在用户消息前面交给模型，trace 输入只记原话", async () => {
  const ctx = turnContext({ now: new Date("2026-12-14T08:04:00Z") });
  assert.match(turnContext({ now: new Date(), notes: "/n/Notes" }), /"notes_folder": "\/n\/Notes"/);
  assert.doesNotMatch(ctx, /notes_folder/);
  assert.equal(ctx, "<context>\n  <time>2026-12-14 周一 16:04:00 UTC+8</time>\n</context>");
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(c) => { seen = c; return a("周一"); }]);
    await runTurn({ brain, system: "s", history: [], user: "今天周几", context: ctx, tools: BUILTIN_TOOLS });
    assert.equal(seen!.messages[0].content, `${ctx}\n今天周几`);
    assert.equal(seen!.systemPrompt, "s");
    assert.equal(exporter.getFinishedSpans().find((x) => x.name === "turn")!.attributes["langfuse.trace.input"], "今天周几");
  } finally {
    await shutdownTracing();
  }
});

test("窗口按模型名查目录，折叠线跟着走", () => {
  assert.equal(contextWindowFor("turing/gpt-5.4-mini", {}), 272_000);
  assert.equal(contextWindowFor("deepseek-v4-pro-0813", {}), 1_000_000);
  assert.equal(contextWindowFor("my-own-model", {}), 128_000);
  assert.equal(contextWindowFor("my-own-model", { KOMO_CONTEXT_WINDOW: "64000" }), 64_000);
  const trigger = (model: string, env = {}) => compactionSettings(brainFrom({ baseUrl: "http://localhost", apiKey: "k", model }), env).triggerTokens;
  assert.equal(trigger("turing/gpt-5.4-mini"), 217_600);
  assert.equal(trigger("deepseek-v4-pro"), 400_000);
  assert.equal(trigger("turing/gpt-5.4-mini", { KOMO_COMPACT_TOKENS: "5000" }), 5000);
});

test("侧栏能搜旧会话正文，追加和删除后索引不会过期", async () => {
  const store = newStore(), s = store.create();
  const say = (content: string) => s.appendMessages([{ role: "user", content, timestamp: Date.now() }]);
  say("周末计划");
  for (let i = 0; i < 32; i++) store.create();
  assert.deepEqual(await searchSessions(store, "指弹"), []);
  say("带上吉他练 Fingerstyle 指弹");
  const hits = await searchSessions(store, "指弹 FINGERSTYLE");
  assert.equal(hits[0].title, "周末计划");
  assert.match(hits[0].excerpt, /吉他/);
  store.trash(s.id);
  assert.deepEqual(await searchSessions(store, "指弹"), []);
});

test("重命名保留会话内容，重开和检索都采用新标题", async () => {
  const store = newStore(), s = store.create();
  s.appendMessages([u("讲讲内容"), a("示例")]);
  const before = store.open(s.id).view().messages;
  assert.throws(() => s.rename("   "));
  s.rename("曲谱笔记");
  s.rename("周末 · 和弦练习");
  assert.deepEqual(store.open(s.id).view().messages, before);
  assert.equal((await searchSessions(store, "和弦练习"))[0].title, "周末 · 和弦练习");
  assert.equal((await searchSessions(store, "曲谱笔记")).length, 0);
});

test("重试过的中断轮次不再显示，跑过工具的仍留给模型", () => {
  const store = newStore(), s = store.create();
  s.appendMessages([u("讲讲内容")], "t1");
  s.appendMessages([u("改一下文件"), { role: "toolResult", toolCallId: "x", toolName: "edit", content: [{ type: "text", text: "ok" }], isError: false, timestamp: 1 }], "t2");
  s.retried("t1"); s.retried("t2");
  s.appendMessages([u("讲讲内容"), a("好")], "t3");
  const again = store.open(s.id);
  assert.deepEqual(history(again).map((h) => h.role), ["user", "assistant"]);
  assert.equal(again.view().messages.length, 4);
  assert.equal(again.messageCount, 5);
});

test("没起名的会话用第一句话当标题，不留半截句子", () => {
  assert.equal(opening("写一段 solo，写进吉他谱。风格：摇滚。难度：有挑战。"), "写一段 solo，写进吉他谱");
  assert.equal(opening("F 和弦老是按不响，帮我看看怎么练才能按响它"), "F 和弦老是按不响，帮我看看怎…");
  assert.equal(opening("怎么练？"), "怎么练");
});

test("出错和手动停止的轮次重新打开后仍有说明，不会只剩操作记录", () => {
  const store = newStore(), s = store.create();
  const ended = (stopReason: "error" | "aborted", errorMessage: string) => fauxAssistantMessage([], { stopReason, errorMessage });
  s.appendMessages([u("写到 md 里"), ended("error", "内容审核拦下了")], "t1");
  s.appendMessages([u("再写一次"), ended("aborted", "Request was aborted")], "t2");
  s.appendMessages([u("换个说法"), ended("error", "This operation was aborted")], "t3");
  assert.deepEqual(history(store.open(s.id)).filter((h) => h.role !== "user").map((h) => [h.role, "text" in h && h.text]),
    [["failed", "内容审核拦下了"], ["stopped", "本轮已停止"], ["stopped", "本轮已停止"]]);
});
