import assert from "node:assert/strict";
import { test } from "node:test";
import { brainFrom, askBrain, streamBrain } from "../src/harness/model.js";
import { runTurn } from "../src/harness/loop.js";

type Sent = { path: string; body: any };
/** 假网关：/responses 回两份文字，标成过程说明和最终回答 */
async function withGateway(responses: ((body: any) => [string, string][]) | null, run: (sent: Sent[]) => Promise<void>) {
  const sent: Sent[] = [], original = globalThis.fetch;
  const sse = (events: object[]) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const r = new Request(input, init), body = JSON.parse(await r.text()), path = new URL(r.url).pathname;
    sent.push({ path, body });
    if (path.endsWith("/chat/completions")) return sse([{ choices: [{ index: 0, delta: { content: "普通接口" }, finish_reason: "stop" }] }]);
    if (!responses) return new Response("not found", { status: 404 });
    const items = responses(body);
    return sse([{ type: "response.created", response: { id: "r" } },
      ...items.flatMap(([phase, text], i) => {
        const item = { type: "message", id: `m${i}`, role: "assistant", status: "completed", phase, content: [{ type: "output_text", text, annotations: [] }] };
        return [{ type: "response.output_item.added", output_index: i, item: { ...item, content: [] } }, { type: "response.content_part.added", output_index: i, content_index: 0, item_id: item.id, part: { type: "output_text", text: "", annotations: [] } },
          { type: "response.output_text.delta", output_index: i, content_index: 0, item_id: item.id, delta: text }, { type: "response.output_item.done", output_index: i, item }];
      }),
      { type: "response.completed", response: { id: "r", status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]);
  }) as typeof fetch;
  try { await run(sent); } finally { globalThis.fetch = original; }
}
const brain = (model = "turing/gpt-5.4-mini") => brainFrom({ baseUrl: "http://gateway/v1", apiKey: "k", model });

test("过程说明和最终回答写了同一段：只留最终回答，界面上从头换掉", async () => {
  await withGateway(() => [["commentary", "找到两个版本，选哪个？"], ["final_answer", "找到两个版本，你选哪个？"]], async (sent) => {
    const events: unknown[] = [];
    const r = await runTurn({ brain: brain(), system: "s", history: [], user: "找", tools: [], onEvent: (e) => events.push(e) });
    assert.equal(r.reply, "找到两个版本，你选哪个？");
    assert.equal((r.messages.at(-1)!.content as unknown[]).length, 1);
    assert.deepEqual(events, [{ type: "text", delta: "找到两个版本，选哪个？" }, { type: "text", delta: "找到两个版本，你选哪个？", replace: true }]);
    assert.match(sent[0].path, /\/responses$/); assert.deepEqual(sent[0].body.reasoning, { effort: "none" });
    assert.equal(await askBrain(brain(), "s", "找"), "找到两个版本，你选哪个？");
  });
});

test("只有过程说明时不丢；网关没有 Responses 接口就退回普通接口，并且记住", async () => {
  await withGateway(() => [["commentary", "只有这一段"]], async () => assert.equal(await askBrain(brain(), "s", "q"), "只有这一段"));
  await withGateway(null, async (sent) => {
    const b = brain();
    assert.equal(await askBrain(b, "s", "q"), "普通接口"); assert.equal(await askBrain(b, "s", "q"), "普通接口");
    assert.deepEqual(sent.map((x) => x.path.split("/").at(-1)), ["responses", "completions", "completions"]);
  });
  await withGateway(null, async (sent) => { await askBrain(brain("qwen3"), "s", "q"); assert.match(sent[0].path, /completions$/); });
});

test("谱面图片送入实际请求，历史和本轮记录只存文本", async () => {
  for (const responses of [() => [["final_answer","ok"]] as [string,string][], null]) {
    await withGateway(responses, async sent => {
      const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lm6kAAAAASUVORK5CYII=";
      const result = await runTurn({ brain: brain(), system:"读谱", user:"讲讲内容", images:[{data}],
        history:[{role:"user", content:"过去的问题", timestamp: 1}], tools:[] });
      for (const {body} of sent) {
        const last = (body.input ?? body.messages).at(-1);
        assert.equal(last.role, "user");
        assert.match(JSON.stringify(last.content), /讲讲内容/);
        assert.ok(JSON.stringify(last.content).includes("data:image/png;base64," + data));
      }
      assert.ok(sent.length);
      assert.ok(!JSON.stringify(result.messages).includes(data));
    });
  }
});

test("Claude 走普通接口：不发 enable_thinking，推理用 reasoning_effort，并标出缓存", async () => {
  await withGateway(null, async (sent) => {
    const b = brain("turing/claude-opus-5-6");
    await askBrain(b, "系统提示", "q");
    await streamBrain(b, { systemPrompt: "系统提示", messages: [{ role: "user", content: "q", timestamp: 1 }] }, { effort: "high" }).result();
    const [plain, thinking] = sent.map((x) => x.body);
    assert.ok(sent.every((x) => /completions$/.test(x.path) && !("enable_thinking" in x.body)));
    assert.deepEqual([plain.temperature, plain.reasoning_effort], [0, undefined]);
    assert.deepEqual([thinking.temperature, thinking.reasoning_effort], [undefined, "high"]);
    assert.match(JSON.stringify(plain.messages[0]), /cache_control/);
  });
  await withGateway(null, async (sent) => { await askBrain(brain("qwen3"), "s", "q"); assert.equal(sent[0].body.enable_thinking, false); assert.doesNotMatch(JSON.stringify(sent[0].body), /cache_control/); });
});
