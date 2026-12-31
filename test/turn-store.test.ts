import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { App } from "../src/runtime/app.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { desktopActions } from "../src/surfaces/desktop/runtime.js";
import { agentsClient } from "../src/mcp/agents/client.js";
import { fakeEngine, replying, type Script } from "./fake-engine.js";
import { SendConflict, TurnStore } from "../src/runtime/turn-store.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-runtime-"));
after(() => rmSync(scratch, { force: true, recursive: true }));
const dir = () => mkdtempSync(join(scratch, "case-"));
const engine: Script = replying();
function setup(root: string, run: Script = engine) {
  const app = new App({ root, dataDir: root, channel: "desktop", draftSessions: true, engines: { pi: fakeEngine("pi", run) } });
  const view = new Conversations(app);
  const actions = desktopActions(app, view);
  return { app, view, actions, db: app.turns! };
}

test("原生引擎的搜索提示不受 Pi 搜索配置和 bash 沙盒影响", () => {
  const { app, db } = setup(dir());
  try {
    for (const engine of ["codex", "claude-12345678"]) {
      const prompt = app.systemFor(app.session, engine);
      assert.match(prompt, /native web search/);
      assert.doesNotMatch(prompt, /web_fetch|no built-in search|has no network/);
    }
    assert.match(app.systemFor(app.session, "pi"), /web_fetch/);
  } finally {
    db.close();
  }
});

test("桌面发送先落盘，跨重启去重，连续消息合并到同一个执行编号，已撤回的消息不执行", { timeout: 5000 }, async () => {
  const root = dir();
  const first = setup(root);
  const id = first.view.selectedId;
  const receipt = first.actions.send("对照 12 月工资表", id, "send-001");
  assert.equal(receipt.duplicate, false);
  assert.equal(first.actions.send("对照 12 月工资表", id, receipt.sendId).duplicate, true);
  assert.throws(() => first.actions.send("覆盖工资表", id, receipt.sendId), SendConflict);
  first.actions.send("生成差异清单", id, "send-002");
  first.actions.send("发到群里", id, "send-003");
  assert.throws(() => first.actions.cancelSend("send-003", first.actions.newSession()), /撤回/);
  first.actions.cancelSend("send-003", id);
  first.db.close();

  const second = setup(root);
  second.actions.openSession(id);
  assert.deepEqual(second.view.snapshot().queued, ["对照 12 月工资表", "生成差异清单"]);
  const observed = new Set<string>();
  second.view.on((event) => {
    if (event.type === "state") return;
    assert.equal(event.sessionId, id);
    observed.add(event.turnId!);
    if (event.type === "turn_end") second.app.inbox.close();
  });
  await second.view.run();
  const sent = second.actions.send.bind(second.actions);
  assert.throws(() => sent("已关闭", id), /关闭/);
  assert.equal(observed.size, 1);
  const [turnId] = observed;
  assert.ok(turnId);
  assert.deepEqual(second.db.events(id, turnId).map((e) => e.type), ["claimed", "completed"]);
  const entries = second.app.store.open(id).entries.filter((e) => e.type === "message");
  assert.deepEqual(entries.map((e) => [e.turnId, e.message.role === "assistant" ? e.message.content[0] : e.message.content]),
    [[turnId, "对照 12 月工资表\n生成差异清单"], [turnId, { type: "text", text: "已核对" }]]);
  second.db.close();
  const third = setup(root);
  const retry = third.actions.send("生成差异清单", id, "send-002");
  assert.deepEqual([retry.state, retry.duplicate, retry.turnId], ["completed", true, turnId]);
  assert.equal(third.actions.send("发到群里", id, "send-003").state, "cancelled");
  assert.equal(third.db.pending().length, 0);
  third.db.close();
});

test("进程在等审批时退出，原轮不重放，同会话等人核对，其他会话照常运行", { timeout: 10000 }, async () => {
  const root = dir();
  const script = `
    import { App } from "./src/runtime/app.ts";
    import { Conversations } from "./src/surfaces/conversations.ts";
    const root = process.argv[1];
    import { fakeEngine } from "./test/fake-engine.ts";
    const app = new App({ root, dataDir: root, channel: "desktop", draftSessions: true, engines: {
      pi: fakeEngine("pi", async (input, turn) => {
        turn.emit({ type: "item.started", itemType: "tool", title: "fs__write_file", input: {}, itemId: "write" });
        await turn.ask("ask-write", { tool: "fs__write_file", input: {}, risk: "destructive", itemId: "write" });
      }),
    }});
    const view = new Conversations(app);
    const a = view.selectedId;
    const b = view.newSession();
    view.on((event) => {
      if (event.type !== "approval") return;
      view.send("生成发布通知", a);
      view.send("核对退款明细", b);
      process.stdout.write(JSON.stringify({ a, b, approval: event.id, turnId: event.turnId }), () => process.exit(0));
    });
    view.send("写入发布清单", a, "s1");
    await view.run();
  `;
  const { a, b, approval, turnId } = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, root],
    { encoding: "utf8", timeout: 5000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }));
  const { app, actions, view, db } = setup(root);
  actions.openSession(a);
  const snapshot = view.snapshot();
  assert.deepEqual(snapshot.reviews.map((e) => [e.text, e.state]), [["写入发布清单", "interrupted"]]);
  assert.deepEqual(snapshot.reviews[0].events.map((e) => e.type), ["claimed", "tool_start", "approval", "interrupted"]);
  assert.deepEqual(snapshot.approvals, []);
  assert.throws(() => actions.approve(approval, "y", a), /已处理/);
  assert.throws(() => actions.review(turnId, b), /不属于/);
  assert.deepEqual(db.events(b, turnId), []);
  const seen: string[] = [];
  view.on((event) => {
    if (event.type === "input") seen.push(event.text);
    if (event.type === "turn_end") {
      if (event.sessionId === b) actions.review(turnId, a);
      else app.inbox.close();
    }
  });
  await view.run();
  assert.deepEqual(seen, ["核对退款明细", "生成发布通知"]);
  assert.deepEqual(view.snapshot().reviews, []);
  db.close();
});

test("重试跨重启保留原文和权限，在后续消息前单独执行，重复点击不会再发一次", { timeout: 5000 }, async () => {
  const root = dir();
  const first = setup(root);
  const id = first.view.selectedId;
  first.actions.setMode("ask", id);
  first.actions.send("查一下 Notion", id);
  first.actions.send("最近两周的", id);
  const original = first.db.claim(true)!;
  first.actions.send("接着看下周的安排", id);
  first.db.finish(original.turnId, "interrupted", "应用退出");
  assert.equal(first.db.claim(true), undefined);
  first.db.close();

  const { view, actions, db } = setup(root);
  actions.openSession(id);
  assert.equal(view.snapshot().reviews[0].canRetry, true);
  actions.setMode("full", id);
  assert.throws(() => actions.retry(original.turnId, actions.newSession()), /不属于/);
  actions.openSession(id);
  actions.retry(original.turnId, id);
  assert.throws(() => actions.retry(original.turnId, id), /已处理/);
  assert.deepEqual(view.snapshot().reviews, []);
  assert.deepEqual(view.snapshot().queued, ["查一下 Notion\n最近两周的", "接着看下周的安排"]);
  assert.equal(db.pending()[0].mode, "ask");
  assert.equal(db.events(id, original.turnId).at(-1)?.sendId, db.pending()[0].sendId);
  db.close();

  const seen: string[] = [];
  const next = setup(root, async input => { seen.push(input.text); return "完成"; });
  next.view.on(e => { if (e.type === "turn_end" && seen.length === 2) next.app.inbox.close(); });
  await next.view.run();
  assert.deepEqual(seen, ["查一下 Notion\n最近两周的", "接着看下周的安排"]);
  next.db.close();
});

test("引擎断连和失败都能重试，已完成的消息不能重试", { timeout: 5000 }, async () => {
  let attempts = 0;
  const { app, view, actions, db } = setup(dir(), async (_input, turn) => {
    attempts++;
    if (attempts === 1) return turn.complete("interrupted", { input: 0, output: 0, cacheRead: 0 });
    if (attempts === 2) throw new Error("连接失败");
    return "成功";
  });
  const id = view.selectedId;
  actions.send("刚才那条消息", id);
  const turns: string[] = [];
  view.on(e => {
    if (e.type !== "turn_end") return;
    turns.push(e.turnId!);
    if (attempts < 3) actions.retry(e.turnId!, id);
    else app.inbox.close();
  });
  await view.run();
  assert.equal(new Set(turns).size, 3);
  assert.deepEqual(view.snapshot().reviews, []);
  assert.throws(() => db.retry(id, turns[2], mode => mode), /已处理/);
  db.close();
});

test("自动任务不能作为用户消息重试，拒绝重试后仍可核对", () => {
  const { db, view, actions } = setup(dir());
  const sessionId = view.selectedId;
  db.accept({ sessionId, engine: "pi", mode: "ask", sendId: "job", text: "自动任务",
    origin: { kind: "assignment", assignmentId: "job" } });
  const turn = db.claim(true)!;
  db.finish(turn.turnId, "failed");
  assert.equal(db.reviews()[0].canRetry, false);
  assert.throws(() => actions.retry(turn.turnId, sessionId), /用户消息/);
  assert.equal(db.pending().length, 0);
  actions.review(turn.turnId, sessionId);
  db.close();
});

test("定时任务绑定创建会话，归档时暂停，恢复后按到期时间去重", async () => {
  const root = dir();
  const { app, view, actions, db } = setup(root);
  const a = view.selectedId;
  const schedule = app.tools.find((t) => t.name === "trigger")!;
  await schedule.run({ action: "create", name: "核对", instructions: "核对交接单", schedule: { type: "once", at: "2099-01-01 09:00" } }, { now: () => new Date() });
  const file = app.scheduler.file;
  const saved = readFileSync(file, "utf8");
  assert.equal(app.scheduler.list()[0].target?.sessionId, a);
  const b = actions.newSession();
  const now = new Date("2099-01-01T01:00:00Z");
  app.checkTasks(now);
  assert.deepEqual(view.snapshot().queue, []);
  assert.equal(db.pending()[0].sessionId, a);
  assert.equal(app.scheduler.list().length, 0);
  writeFileSync(file, saved);
  app.checkTasks(new Date(now.getTime() + 240000));
  assert.equal(db.pending().length, 1);
  actions.cancelSend(db.pending()[0].sendId, a);
  writeFileSync(file, saved);
  actions.trashSession(a);
  app.checkTasks(now);
  assert.equal(app.scheduler.list().length, 1);
  assert.equal(db.pending().length, 0);
  actions.restoreSession(a);
  actions.openSession(b);
  app.checkTasks(now);
  assert.equal(app.scheduler.list().length, 0);
  assert.equal(db.pending().length, 0); // The original occurrence was already withdrawn.
  db.close();
});

test("第二个执行器不能接管还在运行的工作区，不同引擎和权限的消息分开执行", () => {
  const root = dir();
  const file = join(root, "runtime.sqlite");
  const first = new TurnStore(file, root, "desktop");
  const item = { sessionId: "abc12345", sendId: "s1", text: "整理交接记录", engine: "pi", mode: "ask" } as const;
  first.accept(item);
  first.accept({ ...item, sendId: "s2", mode: "full" });
  first.accept({ ...item, sendId: "s3", engine: "codex" });
  const claimed = first.claim(true)!;
  assert.deepEqual(claimed.sendIds, ["s1"]);
  const other = new TurnStore(file, root, "web");
  other.accept(item);
  assert.equal(other.claim(true), undefined);
  assert.equal(first.accept(item).state, "running");
  first.finish(claimed.turnId, "completed");
  const next = first.claim(true)!;
  assert.deepEqual(next.sendIds, ["s2"]);
  first.finish(next.turnId, "completed");
  assert.equal(other.claim(true)?.engine, "pi");
  first.close();
  other.close();
});

test("审批决定和工具状态跟随执行编号，过期的停止操作不能取消新一轮", { timeout: 5000 }, async () => {
  const root = dir();
  const { app, actions, view, db } = setup(root, async (input, turn) => {
    const answer = await turn.ask("ask-write", { tool: "Write", risk: "write", input: { private: "secret" }, itemId: "write", requiresExplicitApproval: true });
    assert.equal(answer, "allow");
    return engine(input, turn);
  });
  const id = view.selectedId;
  actions.send("写入交接单", id, "handoff");
  let turnId = "";
  view.on((event) => {
    if (event.type === "approval") {
      turnId = event.turnId!;
      assert.equal(actions.send("写入交接单", id, "handoff").state, "approval");
      assert.equal(actions.stop(id, "old-turn"), false);
      actions.approve(event.id, "y", id);
    }
    if (event.type === "turn_end") app.inbox.close();
  });
  await view.run();
  const events = db.events(id, turnId);
  assert.equal(events.find((e) => e.type === "approval_done").answer, "y");
  assert.doesNotMatch(JSON.stringify(events), /secret/);
  db.close();
});

test("恢复时默认引擎和权限已变化，仍然用收到消息时的 Pi 并询问写入权限", { timeout: 5000 }, async () => {
  const root = dir();
  const first = setup(root);
  const id = first.view.selectedId;
  first.actions.setMode("ask", id);
  first.actions.send("更新发版记录", id, "update");
  first.db.close();

  const approvals: string[] = [];
  const executed: string[] = [];
  const resumed = new App({
    root, dataDir: root, channel: "desktop", defaultEngine: "codex", mode: "full",
    engines: {
      codex: fakeEngine("codex", async (input, turn) => { executed.push("codex"); return engine(input, turn); }),
      pi: fakeEngine("pi", async (input, turn) => {
        const tools = await agentsClient(input.agents!).tools();
        assert.ok(!tools.some(t=>t.name==="trigger"));
        const tool = tools.find(t=>t.name==="use_tool")!;
        const result = await Promise.resolve(tool.run({ name:"trigger", arguments:{ action: "create", name: "发版", instructions: "记录发版", schedule: { type: "once", at: "2099-01-01 09:00" } } }, { now: () => new Date() })).then(() => "allowed", (e: Error) => e.message);
        executed.push("pi:" + (/denied/.test(result) ? "denied" : result));
        return engine(input, turn);
      }),
    },
  });
  const view = new Conversations(resumed);
  view.openSession(id);
  assert.equal(view.snapshot().engine, "pi");
  view.on((event) => {
    if (event.type === "approval") {
      approvals.push(event.mode);
      view.approve(event.id, "n", id);
    }
    if (event.type === "turn_end") resumed.inbox.close();
  });
  await view.run();
  assert.deepEqual(approvals, ["ask"]);
  assert.deepEqual(executed, ["pi:denied"]);
  resumed.turns?.close();
});

test("会话选择先于工具桥生效，关闭的应用无法被搜索、直接调用或转调", async () => {
  const root = dir();
  const calls: string[] = [], lists: string[][] = [], results: string[] = [];
  const { app, actions, view, db } = setup(root, async (input) => {
    const tools = await agentsClient(input.agents!).tools();
    lists.push(tools.map((t) => t.name));
    const ctx = { now: () => new Date() };
    const find = tools.find((t) => t.name === "find_tool");
    if (find && lists.length === 1) {
      results.push(await find.run({ query: "notion__edit" }, ctx));
      const use = tools.find((t) => t.name === "use_tool")!;
      for (const name of ["notion__edit", "github__create", "github__read"]) {
        try { results.push(await use.run({ name }, ctx)); }
        catch (error) { results.push(String(error)); }
      }
    }
    return "完成";
  });
  const extra = ["notion__edit", "github__create", "github__read"].map((name) => ({
    name, source: "mcp:" + name.split("__")[0], risk: "read" as const, parameters: { type: "object", properties: {} },
    description: name.endsWith("read") ? "x".repeat(21000) : "write",
    run: () => { calls.push(name); return "ok"; },
  }));
  try {
    app.setExtraTools(extra);
    const id = view.selectedId;
    actions.setSessionTools({ source: "mcp:notion", enabled: false }, id);
    actions.setSessionTools({ source: "mcp:github", name: "github__create", enabled: false }, id);
    assert.match(app.systemFor(app.session), /find_tool/);
    assert.doesNotMatch(JSON.stringify(app.promptView(app.session)), /notion__edit|github__create/);
    await app.turn("读一下发布记录", "user", 1);
    assert.equal(lists[0].includes("find_tool"), true);
    assert.doesNotMatch(results[0], /notion__edit|github__create/);
    assert.match(results[1], /unknown tool/);
    assert.match(results[2], /unknown tool/);
    assert.deepEqual(calls, ["github__read"]);
    assert.deepEqual(app.store.open(id).mcpSelection, ["mcp:github/github__read"]);
    const other = actions.newSession();
    assert.equal(view.snapshot().sessionTools.follow, true);
    assert.equal(view.snapshot().sessionTools.catalog.filter((t) => t.enabled).length, 3);
    actions.setSessionTools("none", other);
    app.setExtraTools([...extra, { ...extra[0], name: "notion__read" }]);
    assert.equal(view.snapshot().sessionTools.catalog.some((t) => t.enabled), false);
    assert.match(app.systemFor(app.getSession(other)), /find_tool/);
    assert.doesNotMatch(JSON.stringify(app.promptView(app.getSession(other))), /notion__|github__/);
    assert.equal(view.snapshot().sessionTools.listed.includes("delegate"), true);
    actions.openSession(id);
    assert.deepEqual(view.snapshot().sessionTools.catalog.filter((t) => t.enabled).map((t) => t.name), ["github__read"]);
    actions.setSessionTools({ source: "mcp:github", name: "github__read", enabled: false }, id);
    actions.setSessionTools({ source: "mcp:github", name: "github__create", enabled: true }, id);
    await app.turn("看一下可用工具", "user", 1);
    assert.ok(lists[1].includes("github__create"));
    assert.ok(lists[1].includes("find_tool") && !lists[1].includes("notion__edit"));
    actions.send("下一轮", id, "tools-queued");
    assert.throws(() => actions.setSessionTools("follow", id), /回复完/);
  } finally {
    app.shutdown();
    db.close();
  }
});

test("项目文件夹挪走并留下软链接后，没处理的失败还能看到并重试，别的工作区不受影响", () => {
  const base = dir(), was = join(base, "old"), now = join(base, "new"), other = join(base, "other");
  for (const path of [was, other]) mkdirSync(path);
  const file = join(base, "runtime.sqlite");
  const item = { sessionId: "abc12345", sendId: "s1", text: "写到 md 里", engine: "pi", mode: "ask" } as const;
  const before = new TurnStore(file, was, "desktop");
  before.accept(item);
  const { turnId } = before.claim(true)!;
  before.finish(turnId, "failed", "content_filter");
  before.close();
  const apart = new TurnStore(file, other, "desktop");
  apart.accept({ ...item, sendId: "s2" });
  apart.close();

  renameSync(was, now);
  symlinkSync(now, was);
  const after = new TurnStore(file, now, "desktop");
  assert.deepEqual(after.reviews().map(r => [r.turnId, r.error, r.canRetry]), [[turnId, "content_filter", true]]);
  assert.equal(after.pending().length, 0);
  after.retry(item.sessionId, turnId, mode => mode);
  assert.equal(after.pending()[0].text, item.text);
  after.close();
});

test("没说过话的对话会重复使用，说过话或有排队消息才新开", { timeout: 5000 }, () => {
  const { actions, view, db } = setup(dir());
  const first = view.selectedId;
  assert.equal(actions.newSession(true), first);
  actions.send("整理交接单", first, "s1");
  const second = actions.newSession(true);
  assert.notEqual(second, first);
  actions.openSession(first);
  assert.equal(actions.newSession(true), second);
  assert.equal(view.selectedId, second);
  assert.notEqual(actions.newSession(), second);
  db.close();
});
