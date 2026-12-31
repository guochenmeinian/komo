/** v0：循环、工具、trace。模型用 pi-ai 的 faux 供应商按剧本回答，不花钱。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { runTurn, type TurnEvent } from "../src/harness/loop.js";
import type { Brain } from "../src/harness/model.js";
import { BUILTIN_TOOLS, calculate } from "../src/tools/tool.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";
import { Type } from "@earendil-works/pi-ai";
import { MAX_TOOL_CHARS } from "../src/tools/tool.js";

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

const NOW = () => new Date("2026-12-14T02:03:00Z");

test("没有工具调用：一步结束，回复就是模型的文本", async () => {
  const { brain, faux } = fakeBrain();
  faux.setResponses([fauxAssistantMessage("你好！")]);
  const r = await runTurn({ brain, system: "s", history: [], user: "hi", tools: BUILTIN_TOOLS });
  assert.deepEqual([r.stop, r.steps, r.reply, r.messages.map((m) => m.role)], ["done", 1, "你好！", ["user", "assistant"]]);
});

test("工具调用：执行后把结果交回模型，第二步给出回复；事件按顺序推出", async () => {
  const { brain, faux } = fakeBrain();
  let seen: Context | null = null;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("calculate", { expression: "(54 + 12) / 3" }, { id: "c1" })], { stopReason: "toolUse" }),
    (ctx) => { seen = ctx; return fauxAssistantMessage("每人 22 元。"); },
  ]);
  const events: TurnEvent[] = [];
  const r = await runTurn({ brain, system: "s", history: [], user: "54+12 三个人分", tools: BUILTIN_TOOLS, onEvent: (e) => events.push(e) });
  assert.deepEqual([r.stop, r.steps, r.reply], ["done", 2, "每人 22 元。"]);
  assert.deepEqual(r.messages.map((m) => m.role), ["user", "assistant", "toolResult", "assistant"]);
  const result = seen!.messages[2];
  assert.equal(result.role === "toolResult" && result.content[0].type === "text" && result.content[0].text, "22");
  assert.deepEqual(events.filter((e) => e.type !== "text"), [
    { type: "tool_start", id: "c1", name: "calculate", args: { expression: "(54 + 12) / 3" } },
    { type: "tool_running", id: "c1" },
    { type: "tool_end", id: "c1", name: "calculate", ok: true, output: "22" },
  ]);
});

test("工具出错、参数不对、没有这个工具：都作为错误结果交回模型，不中断", async () => {
  const { brain, faux } = fakeBrain();
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall("calculate", { expression: "rm -rf /" }, { id: "a" }),
      fauxToolCall("calculate", {}, { id: "b" }),
      fauxToolCall("send_email", { to: "x" }, { id: "c" }),
    ], { stopReason: "toolUse" }),
    fauxAssistantMessage("算不了。"),
  ]);
  const r = await runTurn({ brain, system: "s", history: [], user: "x", tools: BUILTIN_TOOLS });
  const results = r.messages.filter((m) => m.role === "toolResult");
  assert.deepEqual(results.map((m) => m.isError), [true, true, true]);
  const text = (i: number) => { const c = results[i].content[0]; return c.type === "text" ? c.text : ""; };
  assert.match(text(0), /^Error: only numbers/);
  assert.match(text(1), /^Error: Validation failed for tool "calculate":[\s\S]*expression/);
  assert.equal(text(2), "Error: unknown tool: send_email");
  assert.equal(r.reply, "算不了。");
});

test("工具结果太长截断；调模型超过 maxSteps 停下", async () => {
  const { brain, faux } = fakeBrain();
  const big = { ...calculate, name: "dump", parameters: Type.Object({}), run: () => "x".repeat(MAX_TOOL_CHARS + 500) };
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("dump", {})], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("dump", {})], { stopReason: "toolUse" }),
  ]);
  const r = await runTurn({ brain, system: "s", history: [], user: "x", tools: [big], maxSteps: 2 });
  assert.deepEqual([r.stop, r.steps], ["max_steps", 2]);
  const c = r.messages[2].role === "toolResult" ? r.messages[2].content[0] : null;
  assert.match(c?.type === "text" ? c.text : "", /\[truncated 500 chars\]$/);
});

test("多轮：上一轮的消息原样接上；get_time 用注入的时间", async () => {
  const { brain, faux } = fakeBrain();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("get_time", { timezone: "Asia/Shanghai" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("现在 10:03。"),
    (ctx) => fauxAssistantMessage(`你前面问过 ${ctx.messages.length - 1} 条之前的消息`),
  ]);
  const first = await runTurn({ brain, system: "s", history: [], user: "几点了", tools: BUILTIN_TOOLS, now: NOW });
  const tr = first.messages[2];
  assert.match(tr.role === "toolResult" && tr.content[0].type === "text" ? tr.content[0].text : "", /10:03/);
  const second = await runTurn({ brain, system: "s", history: first.messages, user: "我刚问了啥", tools: BUILTIN_TOOLS });
  assert.equal(second.reply, "你前面问过 4 条之前的消息");
});

test("trace：一轮一条，turn 下面是 generation、tool、generation，带 session 和用量", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const { brain, faux } = fakeBrain();
    brain.options = { sessionId: "cache" }; // faux 带 sessionId 时模拟缓存，第二次调用会有 cacheRead
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("calculate", { expression: "1+1" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("2")]),
    ]);
    const r = await runTurn({ brain, system: "s", history: [], user: "1+1", tools: BUILTIN_TOOLS, sessionId: "cli:abc" });
    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.name === "turn")!;
    assert.equal(root.spanContext().traceId, r.traceId);
    assert.deepEqual([root.attributes["langfuse.session.id"], root.attributes["langfuse.trace.input"], root.attributes["langfuse.trace.output"]], ["cli:abc", "1+1", "2"]);
    const kids = spans.filter((s) => s.parentSpanContext?.spanId === root.spanContext().spanId)
      .sort((a, b) => a.startTime[0] - b.startTime[0] || a.startTime[1] - b.startTime[1]);
    assert.deepEqual(kids.map((s) => [s.name, s.attributes["langfuse.observation.type"]]),
      [["generation", "generation"], ["tool calculate", "tool"], ["generation", "generation"]]);
    // pi-ai 的 usage.input 本来就不含 cacheRead，报给 Langfuse 时不能再减一次
    const u = kids.filter((s) => s.name === "generation").map((s) => JSON.parse(String(s.attributes["langfuse.observation.usage_details"])));
    assert.ok(u[1].input_cached_tokens > 0, JSON.stringify(u));
    assert.deepEqual([u[0].input + u[1].input, u[0].input_cached_tokens + u[1].input_cached_tokens, u[0].output + u[1].output],
      [r.usage.input, r.usage.cacheRead, r.usage.output]);
  } finally {
    await shutdownTracing();
  }
});

test("收到推理增量后仍有单次生成时限，不执行迟到的工具调用", async () => {
  const {brain} = fakeBrain();
  let seen: AbortSignal | undefined;
  let count = 0;
  brain.models.stream = ((_model: unknown, _ctx: unknown, options: {signal:AbortSignal}) => {
    seen = options.signal;
    return {
      async *[Symbol.asyncIterator]() {
        yield {type:"thinking_delta",delta:"…"};
        await new Promise(resolve => setTimeout(resolve,60));
        yield {type:"text_delta",delta:"late"};
      },
      result: async () => fauxAssistantMessage("late")
    };
  }) as unknown as typeof brain.models.stream;
  const args = {brain, system:"s",history:[],user:"hello",tools:[],generationTimeoutMs:15,onEvent:()=>count++};
  const result = await runTurn(args);
  assert.equal(result.stop,"error");
  assert.match(result.error!,/超时/);
  assert.ok(seen?.aborted);
  assert.equal((await runTurn({...args,signal:AbortSignal.abort()})).stop,"aborted");
  await new Promise(resolve => setTimeout(resolve,65));
  assert.equal(count,1);
});

test("被内容审核误拦：没有输出就重发一次，再被拦才报错", async () => {
  const blocked = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "Provider finish_reason: content_filter" });
  const { brain, faux } = fakeBrain();
  faux.setResponses([blocked(), fauxAssistantMessage("1645")]);
  const ok = await runTurn({ brain, system: "s", history: [], user: "写级数", tools: BUILTIN_TOOLS });
  assert.deepEqual([ok.stop, ok.reply, ok.messages.length], ["done", "1645", 2]);
  faux.setResponses([blocked(), blocked()]);
  const no = await runTurn({ brain, system: "s", history: [], user: "写级数", tools: BUILTIN_TOOLS });
  assert.equal(no.stop, "error");
  assert.match(no.error ?? "", /内容审核/);
});

test("工具页图只进入模型请求，不进入持久化的工具结果",async()=>{
  const {brain,faux}=fakeBrain();
  brain.model={...brain.model,input:["image","text"]};
  let image=false;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("document_read",{})],{stopReason:"toolUse"}),
    ctx=>{const m=ctx.messages.at(-1);image=m?.role==="toolResult" && m.content.some(c=>c.type==="image" && c.data==="pageData"); return fauxAssistantMessage("看到了");}
  ]);
  const result=await runTurn({brain,system:"s",history:[],user:"看谱",tools:[{...calculate,name:"document_read",parameters:Type.Object({}),run:(_,ctx)=>{ctx.image?.("pageData");return "第 5 页";}}]});
  assert.ok(image);
  assert.doesNotMatch(JSON.stringify(result.messages),/pageData/);
});

test("Pi 只向模型发送精简后的当前消息，历史仍能恢复原引用",async()=>{
  const {brain,faux}=fakeBrain();
  const user="请看这里\n\n[komo selection]\n[{\"chart\":{\"revision\":\"v3\"}}]";
  let sent="";
  faux.setResponses([ctx=>{sent=String(ctx.messages.at(-1)?.content);return fauxAssistantMessage("收到");}]);
  const result=await runTurn({brain,system:"s",history:[],user,modelText:"请看这里",context:"v3",tools:[]});
  assert.equal(sent,"v3\n请看这里");
  assert.equal(result.messages[0].content,"v3\n"+user);
});
