import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/runtime/app.js";
import type { AppEvent } from "../src/runtime/events.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { desktopActions } from "../src/surfaces/desktop/runtime.js";
import { createEngines } from "../src/engines/index.js";
import { prepareCodexHome } from "../src/engines/codex-home.js";
import { SessionStore } from "../src/runtime/session.js";
import { fakeEngine } from "./fake-engine.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-engines-"));
after(() => rmSync(scratch, { force: true, recursive: true }));

const fixture = String.raw`
const { createInterface } = require("node:readline");
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const mcpFile = process.argv.includes("--mcp-config") ? process.argv[process.argv.indexOf("--mcp-config") + 1] : undefined;
const mcp = mcpFile && existsSync(mcpFile) ? JSON.parse(readFileSync(mcpFile, "utf8")) : undefined;
const lines = createInterface({ input: process.stdin });
const codex = process.argv.includes("app-server");
const session = codex ? "codex-test-thread" : "a48cac4c-fa25-4d2d-aba1-991b6bdef672";
const turn = "native-turn";
let initialized = false;
const send = (row) => console.log(JSON.stringify(row));
const notify = (method, params = {}) => send({ method, params: { threadId: session, turnId: turn, ...params } });
const requestApproval = () => {
  if (codex) {
    const own = { id: "own", type: "mcpToolCall", server: "komo", tool: "song_read", arguments: { from_bar: 1 } };
    notify("item/started", { item: { ...own, status: "inProgress" } });
    notify("item/completed", { item: { ...own, status: "completed", result: { content: [{ type: "text", text: "1 | C | 1:1/3" }] } } });
    notify("item/started", { item: { id: "change", type: "fileChange", status: "inProgress", changes: [{ path: "handoff.md", kind: { type: "add" }, diff: "+检查回滚工单" }] } });
    send({ id: "approval-1", method: "item/fileChange/requestApproval", params: { threadId: session, turnId: turn, itemId: "change" } });
  } else {
    send({ type: "assistant", message: { id: "msg-1", content: [{ type: "tool_use", id: "change", name: "Write", input: { file_path: process.cwd() + "/handoff.md" } }] } });
    send({ type: "control_request", request_id: "approval-1", request: { subtype: "can_use_tool", tool_name: "Write", tool_use_id: "change", input: { file_path: process.cwd() + "/handoff.md" } } });
  }
};
const deliver = (allowed) => {
  if (codex) {
    notify("item/completed", { item: { id: "change", type: "fileChange", status: allowed ? "completed" : "declined", changes: [{ path: "handoff.md" }] } });
    notify("item/agentMessage/delta", { threadId: "unrelated", itemId: "msg-2", delta: "WRONG THREAD" });
    notify("item/agentMessage/delta", { itemId: "msg-2", delta: allowed ? "交接已完成。" : "写入被拒绝。" });
    notify("turn/completed", { turn: { id: turn, status: "completed" } });
  } else {
    send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "change", content: allowed ? "wrote file" : "declined", is_error: !allowed }] } });
    send({ type: "stream_event", event: { type: "message_start", message: { id: "msg-2" } } });
    send({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: allowed ? "交接已" : "写入被" } } });
    send({ type: "assistant", message: { id: "msg-2", content: [{ type: "text", text: allowed ? "交接已完成。" : "写入被拒绝。" }] } });
    send({ type: "result", subtype: "success", is_error: false, session_id: session, result: allowed ? "交接已完成。" : "写入被拒绝。" });
  }
};
lines.on("line", (line) => {
  const message = JSON.parse(line);
  appendFileSync("wire.ndjson", JSON.stringify({ args: process.argv.slice(2), message, leaked: !!process.env.KOMO_TEST_PRIVATE_TOKEN, mcp, agentsToken: process.env.KOMO_AGENTS_TOKEN }) + "\n");
  if (codex) {
    switch (message.method) {
      case "initialize":
        if (initialized) return send({ id: message.id, error: { message: "Already initialized" } });
        initialized = true;
        return send({ id: message.id, result: {} });
      case "model/list": return send({ id: message.id, result: { data: [] } });
      case "thread/resume":
        if (message.params.threadId === "busy-cursor") return send({ id: message.id, error: { message: "thread busy-cursor already has an active writer" } });
        if (message.params.threadId === "removed-cursor") return send({ id: message.id, error: { message: "no rollout found for thread id" } });
        return send({ id: message.id, result: { thread: { id: session } } });
      case "thread/start": return send({ id: message.id, result: { thread: { id: session } } });
      case "turn/start":
        send({ id: message.id, result: { turn: { id: turn } } });
        notify("turn/started", { turn: { id: turn } });
        return requestApproval();
    }
    if (message.id === "approval-1") deliver(message.result.decision === "accept");
  } else if (message.type === "user") {
    send({ type: "system", subtype: "init", session_id: session });
    requestApproval();
  } else if (message.type === "control_response") {
    deliver(message.response.response.behavior === "allow");
  }
});
`;

test("Codex 和 Claude Code 共享 Komo 的审批和历史，重开后分别续接原生会话", { timeout: 10_000 }, async () => {
  const binary = join(scratch, "engine.cjs");
  writeFileSync(binary, `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  const env = { KOMO_CODEX_BIN: binary, KOMO_CLAUDE_BIN: binary, KOMO_TEST_PRIVATE_TOKEN: "private" };
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  const engines = createEngines();
  after(() => Promise.all(Object.values(engines).map((instance) => instance?.dispose())));
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  process.env.KOMO_TEST_PRIVATE_TOKEN = "private";
  try {
    for (const engine of ["codex", "claude"] as const) {
      const dataDir = join(scratch, engine);
      const root = join(dataDir, "sandbox");
      mkdirSync(root, { recursive: true });
      const options = { engines, root, dataDir, channel: "desktop" as const, defaultEngine: engine, draftSessions: true };
      const app = new App(options);
      const conversations = new Conversations(app);
      const actions = desktopActions(app, conversations);
      const original = conversations.selectedId;
      const events: AppEvent[] = [];
      const other = actions.newSession();
      actions.openSession(original);
      app.on((event) => {
        events.push(event);
        if (event.type === "approval") {
          assert.equal(conversations.snapshot().approvals[0]?.itemId, event.itemId);
          assert.equal(event.once, true);
          actions.openSession(other);
          assert.throws(() => actions.approve(event.id, "y", other), /不属于/);
          actions.openSession(original);
          actions.approve(event.id, "y", original);
        }
      });
      const receipt = actions.send("写入发布交接单", original);
      app.on((event) => { if (event.type === "turn_end" || event.type === "error") app.inbox.close(); });
      await conversations.run();
      const turnId = events.find((e) => e.type === "turn_end")?.turnId;
      assert.ok(turnId);
      assert.notEqual(turnId, app.session.execution?.cursor);
      const records = app.turns!.events(original, turnId);
      assert.deepEqual(records[0].sendIds, [receipt.sendId]);
      assert.equal(records.find((row) => row.type === "approval_done")?.answer, "y");
      assert.equal(records.at(-1)?.type, "completed");
      assert.deepEqual(app.history().map((item) => item.role === "tool" ? item.ok : item.text), ["写入发布交接单", ...(engine === "codex" ? [true] : []), true, "交接已完成。"]);
      if (engine === "codex") {
        const own = events.find((e) => e.type === "tool_start" && /song_read$/.test(e.name)) as { id: string };
        assert.ok(events.some((e) => e.type === "tool_running" && e.id === own.id), "Komo 的工具开始就报在跑");
        assert.equal((events.find((e) => e.type === "tool_end" && e.id === own.id) as { output: string }).output, "1 | C | 1:1/3");
      }
      assert.equal(events.some((event) => event.type === "text" && event.delta.includes("WRONG THREAD")), false);
      assert.equal(app.pendingApprovals.length, 0);
      assert.equal(app.session.execution?.engine, engine);
      conversations.dispose();

      const stored = new SessionStore(join(dataDir, "sessions")).open(original);
      const restarted = new App({ ...options, session: stored });
      restarted.on((event) => { if (event.type === "approval") restarted.answer(event.id, "n"); });
      await restarted.turn("再确认一下发布交接单", "user", 1);
      assert.deepEqual(restarted.history().slice(engine === "codex" ? -4 : -3).map((item) => item.role === "tool" ? item.ok : item.text), ["再确认一下发布交接单", ...(engine === "codex" ? [true] : []), false, "写入被拒绝。"]);
      const wire = readFileSync(join(root, "wire.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
      assert.ok(wire.every((row) => !row.leaked));
      const token = /^[0-9a-f]{64}$/;
      assert.ok(wire.every((row) => !row.args.some((arg: string) => /[0-9a-f]{64}/.test(arg))), "token 不能出现在进程参数里");
      if (engine === "codex") {
        const config = wire[0].args.filter((arg: string) => arg.startsWith("mcp_servers.komo."));
        assert.deepEqual(config.map((arg: string) => arg.split("=")[0]), ["mcp_servers.komo.command", "mcp_servers.komo.args", "mcp_servers.komo.env_vars",
          "mcp_servers.komo.default_tools_approval_mode", "mcp_servers.komo.tool_timeout_sec"]);
        assert.match(config[2], /KOMO_AGENTS_TOKEN/);
        assert.ok(wire.every((row) => row.args.includes("features.memories=false")), "Codex 自带的记忆要关掉");
        assert.match(wire[0].agentsToken, token);
        assert.match(wire[0].args.find((arg: string) => arg.startsWith("shell_environment_policy.exclude=")), /KOMO_AGENTS_TOKEN/);
      } else {
        assert.equal(wire[0].agentsToken, undefined);
        assert.equal(JSON.parse(wire[0].args[wire[0].args.indexOf("--settings") + 1]).autoMemoryEnabled, false);
        assert.match(wire[0].mcp.mcpServers.komo.env.KOMO_AGENTS_TOKEN, token);
        assert.ok(wire[0].mcp.mcpServers.komo.args[0].endsWith("mcp-proxy.mjs"));
      }
      if (engine === "codex") {
        assert.ok(wire.some((r) => r.message.method === "thread/resume" && r.message.params.threadId === stored.execution?.cursor));
        assert.ok(wire.some((r) => r.message.id === "approval-1" && r.message.result.decision === "decline"));
      } else {
        assert.ok(wire.some((r) => r.args.includes("--resume") && r.args.includes(stored.execution?.cursor)));
        assert.ok(wire.some((r) => r.message.type === "control_response" && r.message.response.response.behavior === "deny"));
      }
    }
  } finally {
    if (previous.KOMO_TEST_PRIVATE_TOKEN === undefined) delete process.env.KOMO_TEST_PRIVATE_TOKEN;
    else process.env.KOMO_TEST_PRIVATE_TOKEN = previous.KOMO_TEST_PRIVATE_TOKEN;
  }
});

test("排队中的会话锁定执行引擎，空闲会话可切换且重启时保留选择", () => {
  const app = new App({
    root: scratch, dataDir: join(scratch, "selection"), channel: "desktop", draftSessions: true,
    engines: { pi: fakeEngine("pi", async () => { throw new Error("unexpected dispatch"); }), codex: fakeEngine("codex", async () => { throw new Error("unexpected dispatch"); }) },
  });
  const conversations = new Conversations(app);
  const first = conversations.selectedId;
  conversations.send("将任务加入 Pi 的队列", first);
  assert.throws(() => conversations.setEngine("codex", first), /处理完/);
  const another = conversations.newSession();
  conversations.setEngine("codex", another);
  assert.equal(conversations.snapshot().engine, "codex");
  conversations.openSession(first);
  assert.equal(conversations.snapshot().engine, "pi");
  assert.equal(conversations.snapshot().engines.find((e) => e.id === "claude")?.available, false);
  app.getSession(another).appendMessages([{ role: "user", content: "开始了", timestamp: Date.now() }]);
  assert.throws(() => conversations.setEngine("pi", another), /新开一个对话/);
  conversations.setEngine("codex", another);
  conversations.dispose();
});

test("停止等待批准的原生轮次会收回审批并释放执行器", { timeout: 10_000 }, async () => {
  const dir = join(scratch, "abort");
  mkdirSync(dir);
  const binary = join(dir, "engine.cjs");
  writeFileSync(binary, `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  const previous = process.env.KOMO_CLAUDE_BIN;
  process.env.KOMO_CLAUDE_BIN = binary;
  const engines = createEngines();
  after(() => Promise.all(Object.values(engines).map((instance) => instance?.dispose())));
  if (previous === undefined) delete process.env.KOMO_CLAUDE_BIN;
  else process.env.KOMO_CLAUDE_BIN = previous;
  const app = new App({ engines, root: dir, dataDir: dir, channel: "desktop", defaultEngine: "claude", draftSessions: true });
  const events: AppEvent[] = [];
  app.on((event) => {
    events.push(event);
    if (event.type === "approval") {
      assert.equal(app.stop("other-session"), false);
      assert.equal(app.stop(), true);
    }
  });
  await app.turn("写入发布交接单", "user", 1);
  assert.equal(app.busy, false);
  assert.equal(app.pendingApprovals.length, 0);
  assert.equal(events.find((event) => event.type === "turn_end")?.stop, "aborted");
  assert.equal(events.some((event) => event.type === "tool_running"), false);
});

for (const cursor of ["removed-cursor","busy-cursor"]) test("Codex 重开线程并补回最近对话 "+cursor, { timeout: 10_000 }, async () => {
  const root = join(scratch, "codex-stale-"+cursor);
  mkdirSync(root);
  const binary = join(root, "engine.cjs");
  writeFileSync(binary, `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  const previous = process.env.KOMO_CODEX_BIN;
  process.env.KOMO_CODEX_BIN = binary;
  const engines = createEngines();
  after(() => Promise.all(Object.values(engines).map((instance) => instance?.dispose())));
  if (previous === undefined) delete process.env.KOMO_CODEX_BIN;
  else process.env.KOMO_CODEX_BIN = previous;
  const app = new App({ engines, root, dataDir: root, channel: "desktop", defaultEngine: "codex" });
  app.session.setExecution("codex", cursor, root);
  app.session.appendMessages([{ role: "user", content: "发布检查包含回滚步骤。", timestamp: Date.now() }]);
  app.on((event) => { if (event.type === "approval") app.answer(event.id, "y"); });
  await app.turn("继续写交接单", "user", 1);
  assert.equal(app.session.execution?.cursor, "codex-test-thread");
  const wire = readFileSync(join(root, "wire.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line).message);
  assert.deepEqual(wire.filter((row) => row.method).map((row) => row.method), ["initialize", "initialized", "thread/resume", "thread/start", "turn/start"]);
  assert.match(wire.find((row) => row.method === "turn/start").params.input[0].text, /发布检查包含回滚步骤/);
});

test("Codex 预热还没完就发消息：同一个进程只初始化一次，这一轮照常跑完", { timeout: 10_000 }, async () => {
  const root = join(scratch, "codex-race");
  mkdirSync(root);
  const binary = join(root, "engine.cjs");
  writeFileSync(binary, `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  const previous = process.env.KOMO_CODEX_BIN;
  process.env.KOMO_CODEX_BIN = binary;
  const engines = createEngines();
  after(() => Promise.all(Object.values(engines).map((instance) => instance?.dispose())));
  if (previous === undefined) delete process.env.KOMO_CODEX_BIN;
  else process.env.KOMO_CODEX_BIN = previous;
  const app = new App({ engines, root, dataDir: root, channel: "desktop", defaultEngine: "codex" });
  const input = { threadId: app.session.id, cwd: root, system: "s" };
  const adapter = engines.codex!.adapter;
  const done = new Promise<string>((resolve) => adapter.onEvent((e) => {
    if (e.type === "request.opened") void adapter.respondToRequest(e.threadId, e.requestId!, { behavior: "allow" });
    if (e.type === "turn.completed") resolve(e.error ?? e.stopReason);
  }));
  void adapter.prepare!(input);
  await adapter.sendTurn({ ...input, text: "写交接单", history: [], approvalMode: "auto" });
  assert.equal(await done, "done");
  const methods = readFileSync(join(root, "wire.ndjson"), "utf8").trim().split("\n").map((line) => JSON.parse(line).message.method);
  assert.equal(methods.filter((m) => m === "initialize").length, 1);
});

test("Codex 连不上时把重试显示出来，最后的报错说该检查什么", { timeout: 10_000 }, async () => {
  const binary = join(scratch, "offline.cjs");
  writeFileSync(binary, `#!${process.execPath}
const send = (row) => console.log(JSON.stringify(row)), ids = { threadId: "t", turnId: "n" };
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "thread/start") send({ id, result: { thread: { id: "t" } } });
  else if (method === "turn/start") {
    send({ id, result: { turn: { id: "n" } } });
    send({ method: "error", params: { ...ids, willRetry: true, error: { message: "Reconnecting... 2/5" } } });
    send({ method: "error", params: { ...ids, willRetry: false, error: { message: "workspace routing discovery failed" } } });
    send({ method: "turn/completed", params: { ...ids, turn: { id: "n", status: "failed", error: { message: "workspace routing discovery failed" } } } });
  } else if (id !== undefined) send({ id, result: { data: [] } });
});
`, { mode: 0o700 });
  const before = process.env.KOMO_CODEX_BIN;
  process.env.KOMO_CODEX_BIN = binary;
  const engines = createEngines();
  if (before === undefined) delete process.env.KOMO_CODEX_BIN; else process.env.KOMO_CODEX_BIN = before;
  after(() => Promise.all(Object.values(engines).map((instance) => instance?.dispose())));
  const dataDir = join(scratch, "offline"), root = join(dataDir, "sandbox");
  mkdirSync(root, { recursive: true });
  const app = new App({ engines, root, dataDir, channel: "cli", defaultEngine: "codex" });
  const events: AppEvent[] = [];
  app.on((e) => events.push(e));
  await app.turn("hello", "user", 1);
  assert.ok(events.some((e) => e.type === "status" && e.label === "连不上 OpenAI，正在重试 2/5"));
  const end = events.find((e) => e.type === "turn_end");
  assert.ok(end?.type === "turn_end" && end.stop === "error");
  assert.match(end.error!, /检查代理或网络.*workspace routing discovery failed/);
});

test("komo 的 CODEX_HOME 不带用户个人的 Codex 记忆，以前链过的也断开，原目录不动", () => {
  const shared = mkdtempSync(join(scratch, "shared-")), own = mkdtempSync(join(scratch, "own-"));
  for (const name of ["memories", "memories_v2", "plugins"]) mkdirSync(join(shared, name));
  writeFileSync(join(shared, "memories_v2", "note.md"), "个人记忆");
  writeFileSync(join(shared, "config.toml"), "");
  symlinkSync(join(shared, "memories_v2"), join(own, "memories_v2"));
  prepareCodexHome(own, shared);
  assert.deepEqual(readdirSync(own).sort(), ["config.toml", "plugins"]);
  assert.equal(readFileSync(join(shared, "memories_v2", "note.md"), "utf8"), "个人记忆");
});
