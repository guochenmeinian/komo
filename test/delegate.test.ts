import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { agentsClient } from "../src/mcp/agents/client.js";
import { App } from "../src/runtime/app.js";
import type { AppEvent } from "../src/runtime/events.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { Coordinator, Refusal } from "../src/runtime/coordinator.js";
import type { SendTurnInput } from "../src/engines/contract.js";
import { fakeEngine, type Script } from "./fake-engine.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-delegate-"));
after(() => rmSync(scratch, { force: true, recursive: true }));
const dir = () => mkdtempSync(join(scratch, "case-"));

async function delegate(input: SendTurnInput, task: string) {
  const tool = (await agentsClient(input.agents!).tools()).find((t) => t.name === "delegate")!;
  return Promise.resolve(tool.run({ task }, { now: () => new Date() })).then(String, (e: Error) => `refused: ${e.message}`);
}

function setup(script: Script, turnsUntilClose: number) {
  const root = dir();
  const app = new App({ root, dataDir: root, channel: "desktop", draftSessions: true, mode: "full", engines: { pi: fakeEngine("pi", script) } });
  const view = new Conversations(app);
  const events: AppEvent[] = [];
  let ends = 0;
  app.on((e) => { events.push(e); if (e.type === "turn_end" && ++ends === turnsUntilClose) app.inbox.close(); });
  return { app, view, events };
}

test("委派：子会话跑完，结果作为新消息回到发起的会话，发起方接着跑一轮", { timeout: 10_000 }, async () => {
  const seen: string[] = [];
  const { app, view, events } = setup(async (input) => {
    seen.push(input.text.split("\n")[0]);
    if (input.text === "比较三家供应商") return delegate(input, "查 A 公司的报价和交期");
    if (input.text.startsWith("[assignment ") && input.text.includes(" from conversation ")) return "A 公司：12 万，交期 3 周";
    return "汇总：A 公司 12 万 / 3 周";
  }, 3);
  const id = view.selectedId;
  view.send("比较三家供应商", id, "first");
  await view.run();
  assert.equal(seen.length, 3);
  assert.match(seen[1], /^\[assignment a\w+ from conversation /);
  assert.match(seen[2], /^\[assignment a\w+ completed\]/);
  const [a] = app.coordinator!.list(events.find((e) => e.type === "turn_end")!.turnId!);
  assert.equal(a.status, "completed");
  assert.equal(a.result, "A 公司：12 万，交期 3 周");
  assert.equal(a.parentSession, id);
  const history = app.history(app.getSession(id)).map((h) => h.role);
  assert.deepEqual(history, ["user", "assistant", "task", "assistant"]);
  const child = app.sessionList().find((s) => s.id === a.session)!;
  assert.match(child.title, /^委派 a\w+ · 查 A 公司的报价和交期/);
  assert.deepEqual(events.filter((e) => e.type === "turn_start").map((e) => e.type === "turn_start" && e.note?.replace(/a\w+/, "aX")), [undefined, "委派 aX", "委派 aX 的结果"]);
});

test("委派深度：第 4 层再委派被拒，拒绝的话交回模型；结果一层层传回根", { timeout: 10_000 }, async () => {
  const replies: string[] = [];
  const { app } = setup(async (input) => {
    if (input.text.includes("completed]")) return "收到下层结果";
    const reply = await delegate(input, "再往下分一层");
    replies.push(reply);
    return reply;
  }, 9);
  const view = new Conversations(app);
  view.send("开始", view.selectedId, "go");
  await view.run();
  assert.equal(replies.length, 5);
  assert.ok(replies.slice(0, 4).every((r) => /^Delegated as a\w+ \(depth \d\)/.test(r)));
  assert.match(replies[4], /This work is already 4 hand-offs deep/);
  const deepest = app.coordinator!.forSession(app.sessionList().filter((s) => s.title.startsWith("委派")).map((s) => s.id).find((id) => app.coordinator!.forSession(id)?.depth === 4)!)!;
  const rootId = deepest.rootId;
  assert.deepEqual(app.coordinator!.list(rootId).map((a) => [a.depth, a.status]), [[1, "completed"], [2, "completed"], [3, "completed"], [4, "completed"]]);
});

test("预算：自上次有进展以来委派到上限就拒绝；有活做完就恢复；总量不恢复", () => {
  const db = new DatabaseSync(":memory:");
  const c = new Coordinator(db, { depth: 4, requests: 2, executions: 100, totalExecutions: 6, failedInARow: 2 });
  const from = { sessionId: "root", rootId: "r1", depth: 0, engine: "pi" as const, mode: "auto" as const };
  let n = 0;
  const session = () => `child-${++n}`;
  const a1 = c.assign(from, "任务一", undefined, session);
  c.assign(from, "任务二", undefined, session);
  assert.throws(() => c.assign(from, "任务三", undefined, session), (e: Error) => e instanceof Refusal && /limit of 2 hand-offs since any work last came back/.test(e.message));
  assert.match(c.settle(a1.id, true, "完成").deliver!, /^\[assignment a\w+ completed\] 任务一\n完成/);
  const a3 = c.assign(from, "任务三", undefined, session);
  c.settle(a3.id, true, "完成");
  c.assign(from, "任务四", undefined, session);
  assert.throws(() => c.assign(from, "任务五", undefined, session), /started 6 turns in all/);
});

test("连续失败到上限停掉整棵树；人停下后不再委派", () => {
  const c = new Coordinator(new DatabaseSync(":memory:"), { depth: 4, requests: 10, executions: 100, totalExecutions: 100, failedInARow: 2 });
  const from = { sessionId: "root", rootId: "r1", depth: 0, engine: "pi" as const, mode: "auto" as const };
  let n = 0;
  const session = () => `child-${++n}`;
  const [a, b, d] = [c.assign(from, "一", undefined, session), c.assign(from, "二", undefined, session), c.assign(from, "三", undefined, session)];
  assert.equal(c.settle(a.id, false, "超时").stopped, undefined);
  const second = c.settle(b.id, false, "超时");
  assert.deepEqual(second.stopped, [d.id]);
  assert.match(second.deliver!, /2 hand-offs of this request failed in a row/);
  assert.equal(c.get(d.id)!.status, "cancelled");
  assert.throws(() => c.assign(from, "四", undefined, session), /failed in a row/);
  const r2 = { ...from, rootId: "r2" };
  const e = c.assign(r2, "五", undefined, session);
  assert.deepEqual(c.stop("r2", "root"), [e.id]);
  assert.equal(c.settle(e.id, true, "完成").deliver, undefined);
  assert.throws(() => c.assign(r2, "六", undefined, session), /The person stopped this request/);
  c.stop("r3", "root");
  assert.throws(() => c.assign({ ...from, rootId: "r3" }, "还没委派过就停了", undefined, session), /The person stopped this request/);
});

test("人停掉根这一轮：排着的子任务撤回，不再跑", { timeout: 10_000 }, async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ran: string[] = [];
  const { app, view } = setup(async (input, turn) => {
    ran.push(input.text.split("\n")[0]);
    if (input.text === "开始") {
      await delegate(input, "子任务");
      if (!turn.signal.aborted) await Promise.race([gate, new Promise((resolve) => turn.signal.addEventListener("abort", resolve))]);
      return "停了";
    }
    return "子任务做完";
  }, 1);
  const events: AppEvent[] = [];
  app.on((e) => events.push(e));
  const id = view.selectedId;
  app.on((e) => { if (e.type === "state" && app.turns!.pending().some((row) => row.origin)) setImmediate(() => app.stop(id)); });
  view.send("开始", id, "go");
  await view.run();
  release();
  assert.deepEqual(ran, ["开始"]);
  assert.equal(app.turns!.pending().length, 0);
  const rootTurn = events.find((e) => e.type === "turn_end")!.turnId!;
  assert.deepEqual(app.coordinator!.list(rootTurn).map((a) => a.status), ["cancelled"]);
  assert.equal(app.coordinator!.budget(rootTurn)?.stopReason, "person");
});
