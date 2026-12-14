/** v6：App 核心和网页后端。模型用 faux，数据写在 test/.tmp-*（跑完删掉）。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@earendil-works/pi-ai";
import { App, type AppEvent } from "../src/app.js";
import type { Brain } from "../src/model.js";
import { listFiles, readForPreview } from "../src/files.js";
import { komoServer } from "../src/server.js";
import { defineTool, type ToolDef } from "../src/tools.js";

const TMP = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".tmp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));
let n = 0;

const notes: string[] = [];
const noteTool: ToolDef = {
  ...defineTool({ name: "note", description: "write a note", parameters: Type.Object({ text: Type.String() }), run: ({ text }) => { notes.push(text); return `saved: ${text}`; } }),
  risk: "write",
};

function makeApp(mode: "ask" | "auto" = "auto", channel: "web" | "desktop" = "web") {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  const dir = join(TMP, `d${++n}`);
  const root = join(dir, "sandbox");
  mkdirSync(root, { recursive: true });
  const app = new App({ brain, root, channel, mode, dataDir: dir, extraTools: [noteTool], extract: false, draftSessions: channel === "desktop" });
  const events: AppEvent[] = [];
  app.on((e) => events.push(e));
  return { app, faux, events };
}

/** 等到某个事件出现 */
function waitFor(app: App, pred: (e: AppEvent) => boolean): Promise<AppEvent> {
  return new Promise((resolve) => { const off = app.on((e) => { if (pred(e)) { off(); resolve(e); } }); });
}

test("一轮：事件顺序、会话落盘、history 把工具调用和结果配成一条", async () => {
  const { app, faux, events } = makeApp();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("note", { text: "买牛奶" }, { id: "c1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("记好了。"),
  ]);
  const running = app.run({ merge: true });
  app.post("记一下买牛奶");
  await waitFor(app, (e) => e.type === "turn_end");
  app.inbox.close();
  await running;

  const types = events.map((e) => e.type).filter((t) => t !== "text" && t !== "status" && t !== "compact");
  assert.deepEqual(types, ["input", "turn_start", "tool_start", "tool_end", "turn_end", "state"]);
  const end = events.find((e) => e.type === "tool_end");
  assert.deepEqual(end && end.type === "tool_end" && [end.args, end.output], [{ text: "买牛奶" }, "saved: 买牛奶"]);
  assert.equal(app.session.messageCount, 4);
  assert.deepEqual(app.history(), [
    { role: "user", text: "记一下买牛奶" },
    { role: "tool", id: "c1", name: "note", args: { text: "买牛奶" }, ok: true, output: "saved: 买牛奶" },
    { role: "assistant", text: "记好了。" },
  ]);
  assert.equal(app.sessionKey, `web:${app.session.id}`);
});

test("权限确认：ask 模式下发 approval 事件，界面 answer 后才执行；拒绝时工具不跑；同一个 id 不能答两次", async () => {
  const { app, faux } = makeApp("ask");
  notes.length = 0;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("note", { text: "A" }, { id: "c1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("note", { text: "B" }, { id: "c2" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("好。"),
  ]);
  const ask = (answer: "y" | "n") => waitFor(app, (e) => e.type === "approval").then((e) => {
    assert.ok(e.type === "approval" && e.tool === "note" && e.risk === "write" && e.mode === "ask");
    assert.equal(app.pendingApprovals.length, 1);
    assert.equal(app.answer(e.id, answer), true);
    assert.equal(app.answer(e.id, answer), false);
  });
  const running = app.run({ merge: true });
  const answered = ask("y").then(() => ask("n"));
  app.post("记 A 和 B");
  await answered;
  await waitFor(app, (e) => e.type === "turn_end");
  app.inbox.close();
  await running;
  assert.deepEqual(notes, ["A"]);
  assert.deepEqual(app.history().filter((h) => h.role === "tool").map((h) => h.role === "tool" && h.ok), [true, false]);
});

test("正在回复时不能换会话或折叠", async () => {
  const { app } = makeApp();
  app.busy = true;
  assert.throws(() => app.newSession(), /等这一轮结束/);
  await assert.rejects(app.compactNow(), /等这一轮结束/);
  app.busy = false;
  const before = app.session.id;
  app.newSession();
  assert.notEqual(app.session.id, before);
});

/** 读 SSE，直到 pred 返回 true；返回读到的所有事件 */
async function readSse(res: Response, pred: (events: { event: string; data: any }[]) => boolean) {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const got: { event: string; data: any }[] = [];
  let buf = "";
  while (!pred(got)) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) got.push({ event: ev, data: JSON.parse(data) });
    }
  }
  await reader.cancel();
  return got;
}

test("网页后端：Host / Content-Type / Origin 检查；SSE 先给 snapshot 再转发事件；通过 HTTP 回答确认", async () => {
  const { app, faux } = makeApp("ask");
  notes.length = 0;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("note", { text: "网页" }, { id: "c1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("好了。"),
  ]);
  const server = komoServer(app, { traceBase: "http://lf/traces/" });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const running = app.run({ merge: true });
  try {
    // 安全检查
    // fetch 会忽略自定义 Host，这里用 http.request 模拟 DNS rebinding：连的是本机，Host 却是别的域名
    const rebind = await new Promise<number>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: "/api/state", headers: { host: `evil.com:${port}` } }, (r) => { r.resume(); resolve(r.statusCode!); }).on("error", reject).end();
    });
    assert.equal(rebind, 403);
    assert.equal((await fetch(`${base}/api/send`, { method: "POST", body: "text=hi", headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 415);
    assert.equal((await fetch(`${base}/api/send`, { method: "POST", body: '{"text":"hi"}', headers: { "content-type": "application/json", origin: "http://evil.com" } })).status, 403);
    const page = await fetch(`${base}/`);
    assert.match(await page.text(), /komo 的电脑/);

    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: base } });
    assert.equal((await post("/api/mode", { mode: "nope" })).status, 400);

    const sse = await fetch(`${base}/api/events`);
    const reading = readSse(sse, (got) => got.some((g) => g.event === "event" && g.data.type === "turn_end"));
    // 收到确认请求就通过 HTTP 允许
    void waitFor(app, (e) => e.type === "approval").then((e) => post("/api/approve", { id: (e as { id: string }).id, answer: "y" }));
    assert.equal((await post("/api/send", { text: "在网页里记一条" })).status, 200);
    const got = await reading;

    assert.equal(got[0].event, "snapshot");
    assert.deepEqual([got[0].data.channel, got[0].data.mode, got[0].data.traceBase, got[0].data.history], ["web", "ask", "http://lf/traces/", []]);
    const types = got.filter((g) => g.event === "event").map((g) => g.data.type).filter((t: string) => !["text", "status", "compact"].includes(t));
    assert.deepEqual(types, ["input", "turn_start", "tool_start", "approval", "approval_done", "tool_end", "turn_end"]);
    assert.deepEqual(notes, ["网页"]);
  } finally {
    app.inbox.close();
    server.closeAllConnections();
    server.close();
    await running;
  }
});

test("文件预览：只认文件目录里的普通文件；../、指向外面的软链接、隐藏文件都拒绝；列表跳过隐藏目录", () => {
  const dir = join(TMP, `f${++n}`);
  const root = join(dir, "sandbox");
  mkdirSync(join(root, "notes"), { recursive: true });
  mkdirSync(join(root, ".tmp"), { recursive: true });
  writeFileSync(join(root, "notes", "todo.md"), "- 买牛奶\n");
  writeFileSync(join(root, ".tmp", "cache"), "x");
  writeFileSync(join(root, "page.html"), "<script>alert(1)</script>");
  writeFileSync(join(dir, "secret.txt"), "不该看到");
  symlinkSync(join(dir, "secret.txt"), join(root, "link.txt"));

  assert.deepEqual(listFiles(root).map((f) => f.path).sort(), ["notes/todo.md", "page.html"]); // 软链接不列出
  assert.deepEqual(readForPreview(root, "notes/todo.md"), { body: Buffer.from("- 买牛奶\n"), type: "text/plain; charset=utf-8" });
  assert.equal(readForPreview(root, "page.html").type, "text/plain; charset=utf-8"); // html 也当纯文本
  assert.throws(() => readForPreview(root, "../secret.txt"), /outside/);
  assert.throws(() => readForPreview(root, "link.txt"), /outside/);
  assert.throws(() => readForPreview(root, ".tmp/cache"), /hidden/);
  assert.throws(() => readForPreview(root, "notes"), /not a file/);
  assert.throws(() => readForPreview(root, "nope.md"), /ENOENT/);
});

test("会话列表：第一句用户的话当标题，跳过 <context> 和定时任务消息", async () => {
  const { app, faux } = makeApp();
  faux.setResponses([fauxAssistantMessage("好的。")]);
  await app.turn("[scheduled task t1, 一次, set 12-14 16:00] 提醒用户喝水", "task", 1);
  faux.setResponses([fauxAssistantMessage("好的。")]);
  await app.turn("帮我规划周末\n第二行不要", "user", 1);
  const first = app.session.id;
  app.newSession();
  const list = app.sessionList();
  assert.deepEqual(list.map((s) => [s.id, s.title, s.messages]).sort(), [[app.session.id, "", 0], [first, "帮我规划周末", 4]].sort());
});

test("桌面：草稿不会落盘或出现在历史；删除已保存对话后保留可恢复的原文", async () => {
  const { app, faux } = makeApp("auto", "desktop");
  const oldEmpty = app.store.create();
  const abandoned = app.session.file;
  app.newSession();
  assert.deepEqual(app.sessionList(), []);
  assert.equal(app.store.latest({ withMessages: true }), null);
  assert.equal(existsSync(abandoned), false);
  assert.equal(existsSync(app.session.file), false);

  faux.setResponses([fauxAssistantMessage("发布检查表整理好了。")]);
  await app.turn("整理发布检查表", "user", 1);
  const saved = app.session;
  assert.deepEqual(app.store.open(saved.id).entries.map((e) => e.type), ["meta", "message", "message"]);
  app.newSession();
  assert.deepEqual(app.sessionList().map((s) => s.id), [saved.id]);
  assert.equal(app.store.latest({ withMessages: true })?.id, saved.id);
  app.openSession(saved.id);
  assert.throws(() => app.trashSession("../tasks"), /无效的会话编号/);
  app.trashSession(saved.id);
  assert.notEqual(app.session.id, saved.id);
  assert.equal(existsSync(app.session.file), false);
  assert.equal(existsSync(oldEmpty.file), true);
  assert.equal(existsSync(saved.file), false);
  assert.match(readFileSync(join(app.store.dir, "trash", `${saved.id}.jsonl`), "utf8"), /整理发布检查表/);
  assert.deepEqual(app.sessionList(), []);
});

test("网页后端：/api/file 读文件目录里的文件，带 nosniff 和 sandbox；越界返回 404", async () => {
  const { app } = makeApp();
  writeFileSync(join(app.root, "hello.md"), "# 你好");
  const server = komoServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const ok = await fetch(`${base}/api/file?path=hello.md`);
    assert.deepEqual([ok.status, ok.headers.get("x-content-type-options"), ok.headers.get("content-security-policy"), await ok.text()], [200, "nosniff", "sandbox", "# 你好"]);
    assert.equal((await fetch(`${base}/api/file?path=${encodeURIComponent("../../package.json")}`)).status, 404);
    assert.deepEqual(((await (await fetch(`${base}/api/files`)).json()) as { files: { path: string }[] }).files.map((f: { path: string }) => f.path), ["hello.md"]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
