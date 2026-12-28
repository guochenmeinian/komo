/** v5：定时任务和收件箱。文件写在 test/.tmp-*（跑完删掉），模型用 faux。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { userTextsOf } from "../src/harness/context.js";
import { runTurn } from "../src/harness/loop.js";
import type { Brain } from "../src/harness/model.js";
import { Inbox } from "../src/runtime/inbox.js";
import { fmtLocal, nextCron, nextRun, parseLocal, Scheduler, scheduleTools, taskMessage, type Task } from "../src/runtime/schedule.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";

const TMP = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".tmp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const newScheduler = () => new Scheduler(join(TMP, `tasks${++n}.json`));
const NOW = new Date("2026-12-14T08:00:00Z"); // 上海 16:00
const min = (k: number) => new Date(NOW.getTime() + k * 60_000);

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

test("本地时间按时区解析成 UTC；cron 和每周规则算出下一次", () => {
  assert.equal(parseLocal("2026-12-14 17:10").toISOString(), "2026-12-14T09:10:00.000Z");
  assert.equal(fmtLocal(new Date("2026-12-14T09:10:00Z")), "12-14 17:10");
  assert.equal(nextCron("0 9 L * *", "Asia/Shanghai", NOW).toISOString(), "2026-12-31T01:00:00.000Z");
  assert.equal(nextCron("0 9 * * MON#2", "Asia/Shanghai", NOW).toISOString(), "2027-01-11T01:00:00.000Z");
  assert.equal(nextRun({ type: "weekly", time: "09:00", weekdays: ["wednesday"] }, NOW, "Asia/Shanghai")!.toISOString(), "2026-12-16T01:00:00.000Z");
});

test("到期：once 跑完停下，daily 排到明天；错过多次只补一次；webhook 不排时间", () => {
  const s = newScheduler();
  s.create({ name: "喝水", prompt: "提醒喝水", when: "schedule", schedule: { type: "once", at: "2026-12-14 16:10" } }, NOW);
  s.create({ name: "日报", prompt: "看 todo", when: "schedule", schedule: { type: "daily", time: "17:00" } }, NOW);
  const hook = s.create({ name: "订单", prompt: "看订单", when: "webhook" }, NOW);
  assert.deepEqual(s.takeDue(min(5)), []);
  const due = s.takeDue(min(60 * 24 * 3));
  assert.deepEqual(due.map((d) => d.task.id), ["t1", "t2"]);
  assert.match(taskMessage(due[1]), /^\[automation t2 "日报", 每天 17:00, \d+ min late because komo was not running\] 看 todo$/);
  assert.deepEqual(s.list().map((t) => [t.id, t.next !== null]), [["t2", true], ["t3", false]]);
  assert.equal(hook.secret?.length, 32);
  assert.throws(() => s.create({ name: "x", prompt: "x", when: "schedule", schedule: { type: "once", at: "2026-12-14 15:00" } }, NOW), /already passed/);
});

test("30 秒后搜索从本轮开始计时，工具调用已耗时 6 秒，到期只投递一次", async () => {
  const scheduler = newScheduler();
  const start = Date.parse("2026-12-16T13:09:12.160+08:00");
  const tool = scheduleTools({ scheduler, messageTime: () => start }).find((t) => t.name === "check_back")!;
  const ctx = { now: () => new Date(start + 6000) };
  const note = "搜索 gpt6.3 并给出来源";
  assert.match(await tool.run({ delay_seconds: 30, note }, ctx), /13:09:42/);
  assert.equal(scheduler.list()[0].next, "2026-12-16T05:09:42.160Z");
  assert.deepEqual(scheduler.takeDue(new Date(start + 29999)), []);
  const [due] = scheduler.takeDue(new Date(start + 30000));
  assert.ok(taskMessage(due).endsWith(note));
  assert.deepEqual(scheduler.takeDue(new Date(start + 35000)), []);
  assert.throws(() => tool.run({ delay_seconds: 30, when: "2099-01-01 17:10" }, ctx), /either/);
  assert.throws(() => tool.run({ delay_seconds: -1 }, ctx), /positive/);
  assert.equal(parseLocal("2026-12-16 13:09:42", "Asia/Shanghai").toISOString(), "2026-12-16T05:09:42.000Z");
});

test("工具：trigger 建、暂停；trigger_info 列出；check_back 单独列", async () => {
  const s = newScheduler();
  const tools = scheduleTools({ scheduler: s });
  const run = (name: string, args: object) => tools.find((t) => t.name === name)!.run(args as never, { now: () => NOW });
  assert.match(await run("trigger", { action: "create", name: "日报", instructions: "看 todo", schedule: { type: "daily", time: "09:00" } }), /^created t1 · 日报 · 每天 09:00 · next/);
  assert.match(await run("trigger", { action: "pause", trigger_id: "t1" }), /paused t1 .* paused/);
  assert.match(await run("check_back", { when: "2099-01-01 17:10", note: "看看构建" }), /will check back 01-01 17:10 \(t2\)/);
  assert.match(await run("check_back", {}), /^t2 · 看看构建 · 回来看一次/);
  assert.match(await run("trigger_info", {}), /t1 · 日报/);
});

test("收件箱：忙时排队，连续的用户消息合成一轮，定时任务单独一轮；管道输入不合并", async () => {
  const inbox = new Inbox();
  const due = { task: { id: "t1", name: "喝水", prompt: "喝水", when: "schedule", enabled: true, next: null, created: NOW.toISOString(), runs: 0, fires: [] } as Task, late: 0 };
  for (const e of [{ kind: "user", text: "帮我查一下" }, { kind: "user", text: "算了，换个问题" }, { kind: "task", due }, { kind: "user", text: "现在几点" }] as const) {
    inbox.push({ ...e, at: 0 } as never);
  }
  assert.deepEqual(await inbox.nextTurn(true), { kind: "user", text: "帮我查一下\n算了，换个问题", merged: 2 });
  assert.equal((await inbox.nextTurn(true))!.kind, "task");
  assert.deepEqual(await inbox.nextTurn(true), { kind: "user", text: "现在几点", merged: 1 });

  const pipe = new Inbox();
  pipe.push({ kind: "user", text: "a", at: 0 });
  pipe.push({ kind: "user", text: "b", at: 0 });
  assert.deepEqual([(await pipe.nextTurn(false))!, (await pipe.nextTurn(false))!].map((t) => t.kind === "user" && t.text), ["a", "b"]);
});

test("收件箱：空着时等下一条；输入关了就结束，除非 keepAlive 说还要等；确认的回答优先拿队首的用户消息", async () => {
  const inbox = new Inbox();
  const waiting = inbox.nextTurn(true);
  setTimeout(() => inbox.push({ kind: "user", text: "来了", at: 0 }), 5);
  assert.equal(((await waiting) as { text: string }).text, "来了");

  // 队首是用户消息：直接当回答
  inbox.push({ kind: "user", text: "y", at: 0 });
  assert.equal(await inbox.takeAnswer(), "y");
  // 队列空：等下一条，这条不进队列
  const ans = inbox.takeAnswer();
  inbox.push({ kind: "user", text: "n", at: 0 });
  assert.equal(await ans, "n");
  assert.equal(inbox.size, 0);

  let alive = true;
  const end = inbox.nextTurn(true, () => alive);
  inbox.close();
  await new Promise((r) => setTimeout(r, 5));
  alive = false;
  inbox.poke();
  assert.equal(await end, null);
  assert.equal(await inbox.takeAnswer(), null);
});

test("定时任务那一轮：模型看到 [scheduled task …]，trace 带 schedule 标签；这句话不算用户原话", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const s = newScheduler();
    s.create({ name: "喝水", prompt: "提醒用户喝水", when: "schedule", schedule: { type: "once", at: "2026-12-14 16:10" } }, NOW);
    const [due] = s.takeDue(min(10));
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(ctx) => { seen = ctx; return fauxAssistantMessage("该喝水啦。"); }]);
    const msg = taskMessage(due);
    const r = await runTurn({ brain, system: "s", history: [], user: msg, tools: [], tags: ["schedule"], metadata: { trigger: "task", task: "t1" } });
    assert.equal(seen!.messages[0].content, "[automation t1 \"喝水\", 一次] 提醒用户喝水");
    const root = exporter.getFinishedSpans().find((x) => x.name === "turn")!;
    assert.deepEqual(root.attributes["langfuse.trace.tags"], ["schedule"]);
    assert.deepEqual([root.attributes["langfuse.trace.metadata.trigger"], root.attributes["langfuse.trace.metadata.task"]], ["task", "t1"]);
    assert.deepEqual(userTextsOf(r.messages), []);
  } finally {
    await shutdownTracing();
  }
});
