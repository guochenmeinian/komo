/** v5：定时任务和收件箱。文件写在 test/.tmp-*（跑完删掉），模型用 faux。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { userTextsOf } from "../src/context.js";
import { runTurn } from "../src/loop.js";
import type { Brain } from "../src/model.js";
import { Inbox } from "../src/runtime.js";
import { fmtLocal, parseLocal, repeatLabel, Scheduler, scheduleTools, taskMessage } from "../src/schedule.js";
import { initTracing, shutdownTracing } from "../src/trace.js";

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

test("本地时间按时区解析成 UTC，显示时再转回来", () => {
  assert.equal(parseLocal("2026-12-14 17:10").toISOString(), "2026-12-14T09:10:00.000Z");
  assert.equal(parseLocal("2026-07-01T09:00", "America/New_York").toISOString(), "2026-07-01T13:00:00.000Z"); // 夏令时 -4
  assert.equal(parseLocal("2026-12-01 09:00", "America/New_York").toISOString(), "2026-12-01T14:00:00.000Z"); // 冬令时 -5
  assert.equal(fmtLocal(new Date("2026-12-14T09:10:00Z")), "12-14 17:10");
  assert.throws(() => parseLocal("明天下午"), /2026-12-14 17:10/);
  assert.deepEqual([0, 60, 1440, 10080, 90].map(repeatLabel), ["一次", "每 1 小时", "每天", "每周", "每 90 分钟"]);
});

test("到期：一次性的取出后删掉；重复的排到下一次；没到的不动；存进文件", () => {
  const s = newScheduler();
  s.add({ prompt: "喝水", at: min(10) }, NOW);
  s.add({ prompt: "站起来走走", at: min(30), everyMinutes: 60 }, NOW);
  s.add({ prompt: "明天的事", at: min(1440) }, NOW);
  assert.deepEqual(s.takeDue(min(5)), []);
  assert.deepEqual(s.takeDue(min(10)).map((d) => [d.task.id, d.late]), [["t1", 0]]);
  assert.deepEqual(s.takeDue(min(31)).map((d) => [d.task.id, d.late]), [["t2", 1]]);
  assert.deepEqual(s.list().map((t) => [t.id, t.next, t.runs]), [["t2", min(90).toISOString(), 1], ["t3", min(1440).toISOString(), 0]]);
  assert.deepEqual(new Scheduler(s.file).list().map((t) => t.id), ["t2", "t3"]);
});

test("komo 没开着时错过的：重复任务错过好几次也只补一次，然后排到下一个未来的时间", () => {
  const s = newScheduler();
  s.add({ prompt: "整点提醒", at: min(60), everyMinutes: 60 }, NOW);
  const due = s.takeDue(min(60 * 5 + 20));
  assert.deepEqual(due.map((d) => [d.task.id, d.late]), [["t1", 260]]);
  assert.equal(s.list()[0].next, min(60 * 6).toISOString());
  assert.match(taskMessage(due[0]), /^\[scheduled task t1, 每 1 小时, set 12-14 16:00, 260 min late because komo was not running\] 整点提醒$/);
});

test("不合理的时间：过去的一次性任务、间隔太短都拒绝；过去的重复任务从下一个未来时间开始", () => {
  const s = newScheduler();
  assert.throws(() => s.add({ prompt: "x", at: min(-1) }, NOW), /already passed/);
  assert.throws(() => s.add({ prompt: "x", at: min(10), everyMinutes: 2 }, NOW), /at least 5 minutes/);
  assert.equal(s.add({ prompt: "每天 9 点", at: parseLocal("2026-12-14 09:00"), everyMinutes: 1440 }, NOW).next, parseLocal("2026-12-15 09:00").toISOString());
});

test("工具：模型用本地时间安排、列出、取消；取消不存在的报错", async () => {
  const s = newScheduler();
  const tools = scheduleTools(s);
  const { brain, faux } = fakeBrain();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("schedule_task", { prompt: "提醒用户喝水", at: "2099-01-01 17:10" }, { id: "1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("list_tasks", {}, { id: "2" }), fauxToolCall("cancel_task", { id: "t9" }, { id: "3" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("好了。"),
  ]);
  const r = await runTurn({ brain, system: "s", history: [], user: "x", tools });
  const out = r.messages.filter((m) => m.role === "toolResult").map((m) => [m.isError, m.content[0].type === "text" ? m.content[0].text : ""]);
  assert.deepEqual(out, [
    [false, "scheduled t1: 01-01 17:10 (一次) — 提醒用户喝水"],
    [false, "t1 · 01-01 17:10 · 一次 · 提醒用户喝水"],
    [true, "Error: no task with id t9"],
  ]);
  assert.equal(JSON.parse(readFileSync(s.file, "utf8"))[0].next, "2099-01-01T09:10:00.000Z");
  assert.deepEqual(tools.map((t) => [t.name, t.risk, t.source]), [["schedule_task", "write", "schedule"], ["list_tasks", "read", "schedule"], ["cancel_task", "write", "schedule"]]);
});

test("收件箱：忙时排队，连续的用户消息合成一轮，定时任务单独一轮；管道输入不合并", async () => {
  const inbox = new Inbox();
  const due = { task: { id: "t1", prompt: "喝水", next: "", everyMinutes: 0, created: NOW.toISOString(), runs: 0 }, late: 0 };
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
    s.add({ prompt: "提醒用户喝水", at: min(10) }, NOW);
    const [due] = s.takeDue(min(10));
    const { brain, faux } = fakeBrain();
    let seen: Context | null = null;
    faux.setResponses([(ctx) => { seen = ctx; return fauxAssistantMessage("该喝水啦。"); }]);
    const msg = taskMessage(due);
    const r = await runTurn({ brain, system: "s", history: [], user: msg, tools: [], tags: ["schedule"], metadata: { trigger: "task", task: "t1" } });
    assert.equal(seen!.messages[0].content, "[scheduled task t1, 一次, set 12-14 16:00] 提醒用户喝水");
    const root = exporter.getFinishedSpans().find((x) => x.name === "turn")!;
    assert.deepEqual(root.attributes["langfuse.trace.tags"], ["schedule"]);
    assert.deepEqual([root.attributes["langfuse.trace.metadata.trigger"], root.attributes["langfuse.trace.metadata.task"]], ["task", "t1"]);
    assert.deepEqual(userTextsOf(r.messages), []);
  } finally {
    await shutdownTracing();
  }
});
