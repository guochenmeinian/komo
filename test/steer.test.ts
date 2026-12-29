import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type, type Context } from "@earendil-works/pi-ai";
import { admit } from "../src/runtime/admission.js";
import { App } from "../src/runtime/app.js";
import type { AppEvent } from "../src/runtime/events.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { runTurn } from "../src/harness/loop.js";
import type { Brain } from "../src/harness/model.js";
import { defineTool } from "../src/tools/tool.js";
import { fakeEngine } from "./fake-engine.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-steer-"));
after(() => rmSync(scratch, { force: true, recursive: true }));
const dir = () => mkdtempSync(join(scratch, "case-"));

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { brain: { models, model: faux.getModel() } as Brain, faux };
}

test("admit：同一会话在跑、引擎能插话、设置相同、前面没有排队的才插话", () => {
  const ok = { engineCanSteer: true, sameTurnSettings: true };
  assert.deepEqual(admit("direct-busy", ok), { action: "steer" });
  assert.deepEqual(admit("direct-busy", { ...ok, engineCanSteer: false }), { action: "queue", reason: "engine" });
  assert.deepEqual(admit("direct-busy", { ...ok, sameTurnSettings: false }), { action: "queue", reason: "settings" });
  assert.deepEqual(admit("direct-busy", { ...ok, automated: true }), { action: "queue", reason: "automated" });
  assert.deepEqual(admit("direct-busy", { ...ok, followUp: "queue" }), { action: "queue", reason: "chose" });
  assert.deepEqual(admit("direct-busy", ok, { queuedAhead: true }), { action: "queue", reason: "behind" });
  assert.deepEqual(admit("direct", {}, { workerBusy: true }), { action: "queue", reason: "worker-busy" });
  assert.deepEqual(admit("direct"), { action: "start" });
});

test("循环：两次模型调用之间取走插话；最终回复时有插话就再跑一步", async () => {
  const { brain, faux } = fakeBrain();
  const contexts: Context[] = [];
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("calculate", { expression: "1+1" }, { id: "c1" })], { stopReason: "toolUse" }),
    (ctx) => { contexts.push({ ...ctx, messages: [...ctx.messages] }); return fauxAssistantMessage("2"); },
    (ctx) => { contexts.push({ ...ctx, messages: [...ctx.messages] }); return fauxAssistantMessage("2，用中文就是二"); },
  ]);
  const queue = [["先说结果"], ["顺便用中文说一遍"], [], []] as string[][];
  const finals: boolean[] = [];
  const r = await runTurn({
    brain, system: "s", history: [], user: "1+1", tools: [(await import("../src/tools/tool.js")).calculate],
    steering: (final) => { finals.push(final); return queue.shift() ?? []; },
  });
  assert.equal(r.reply, "2，用中文就是二");
  assert.deepEqual(r.messages.map((m) => m.role === "user" ? m.content : m.role), ["1+1", "assistant", "toolResult", "先说结果", "assistant", "顺便用中文说一遍", "assistant"]);
  assert.equal(contexts[0].messages.at(-1)?.content, "先说结果");
  assert.equal(contexts[1].messages.at(-1)?.content, "顺便用中文说一遍");
  assert.deepEqual(finals, [false, true, false, true]);
});

test("Pi：会话在跑时再发一句，插进同一轮；只结束一次，队列和会话记录都对得上", { timeout: 10_000 }, async () => {
  const { brain, faux } = fakeBrain();
  const root = dir();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const wait = defineTool({ name: "fs__wait", description: "wait", risk: "read", source: "mcp:fs", parameters: Type.Object({}), run: async () => { await waiting; return "ok"; } });
  let seen: Context | undefined;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("fs__wait", {}, { id: "w1" })], { stopReason: "toolUse" }),
    (ctx) => { seen = ctx; return fauxAssistantMessage("好的，清单按部门分组。"); },
  ]);
  const app = new App({ brain, root, dataDir: root, channel: "desktop", draftSessions: true, extract: true, extraTools: [{ ...wait, source: "mcp:fs" }] });
  const view = new Conversations(app);
  const id = view.selectedId;
  const events: AppEvent[] = [];
  let steered: ReturnType<Conversations["send"]> & { admission?: string } | undefined;
  app.on((e) => {
    events.push(e);
    if (e.type === "tool_running" && !steered) {
      steered = view.send("按部门分组", id, "second");
      setTimeout(release, 20);
    }
    if (e.type === "turn_end") app.inbox.close();
  });
  view.send("整理报销清单", id, "first");
  await view.run();
  assert.equal(steered?.admission, "steer");
  assert.equal(events.filter((e) => e.type === "turn_end").length, 1);
  assert.deepEqual(events.filter((e) => e.type === "input").map((e) => e.type === "input" && e.text), ["整理报销清单", "按部门分组"]);
  const steer = [...seen!.messages].reverse().find((m) => m.role === "user")!;
  assert.equal(steer.content, "按部门分组");
  const turnId = events.find((e) => e.type === "turn_end")!.turnId!;
  assert.deepEqual(app.turns!.events(id, turnId).map((e) => e.type), ["claimed", "tool_start", "tool_running", "steering", "steered", "tool_end", "completed"]);
  assert.equal(app.turns!.pending().length, 0);
  const roles = app.store.open(id).entries.flatMap((e) => e.type === "message" ? [e.message.role] : []);
  assert.deepEqual(roles, ["user", "assistant", "toolResult", "user", "assistant"]);
});

test("引擎没收下插话：消息退回队列，下一轮照常跑", { timeout: 10_000 }, async () => {
  const root = dir();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const texts: string[] = [];
  const engine = fakeEngine("pi", async (input, turn) => {
    texts.push(input.text);
    turn.steer = async () => "refused";
    if (texts.length === 1) await gate;
    return "收到";
  }, { steer: true });
  const app = new App({ root, dataDir: root, channel: "desktop", draftSessions: true, engines: { pi: engine } });
  const view = new Conversations(app);
  const id = view.selectedId;
  let ends = 0;
  app.on((e) => {
    if (e.type === "turn_start" && texts.length === 0) setImmediate(() => { view.send("再加一条", id, "b"); setTimeout(release, 20); });
    if (e.type === "turn_end" && ++ends === 2) app.inbox.close();
  });
  view.send("第一条", id, "a");
  await view.run();
  assert.deepEqual(texts, ["第一条", "再加一条"]);
});

test("Pi 实际收到的系统提示和工具定义与会话预览一致", async () => {
  const { brain, faux } = fakeBrain();
  const root = dir();
  const tool = defineTool({ source: "mcp:github", name: "github__list_issues", description: "List issues", parameters: Type.Object({ repo: Type.String() }), run: () => "[]" });
  const app = new App({ brain, root, dataDir: root, channel: "desktop", extraTools: [tool] });
  try {
    const seen: Context[] = [];
    faux.setResponses([0, 1].map(() => (ctx: Context) => { seen.push(ctx); return fauxAssistantMessage("收到"); }));
    for (const change of ["none", "follow"]) {
      app.setSessionTools(change, app.session);
      const preview = app.promptView(app.session);
      await app.turn("查一下这个仓库", "user", 1);
      const ctx = seen.at(-1)!;
      assert.equal(ctx.systemPrompt, app.systemFor(app.session));
      assert.deepEqual(JSON.parse(JSON.stringify(ctx.tools)), preview.filter((p) => "tool" in p).map((p) => JSON.parse(p.text)));
      assert.equal(ctx.tools!.some((t) => t.name === tool.name), change === "follow");
    }
  } finally {
    app.shutdown();
    app.turns?.close();
  }
});
