import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { App } from "../src/runtime/app.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { desktopActions } from "../src/surfaces/desktop/runtime.js";
import { fakeEngine } from "./fake-engine.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-pin-"));
after(() => rmSync(scratch, { force: true, recursive: true }));

test("会话的工作目录在第一次运行时固定；之后换目录就新开一个会话", { timeout: 10_000 }, async () => {
  const [a, b] = ["a", "b"].map((name) => { const p = join(scratch, name); mkdirSync(p); return p; });
  const data = join(scratch, "data");
  const app = new App({ root: data, dataDir: data, channel: "desktop", draftSessions: true, mode: "full", engines: { pi: fakeEngine("pi", async () => "好") } });
  const view = new Conversations(app);
  const actions = desktopActions(app, view);
  const first = view.selectedId;
  app.setDefaultWorkspace(a);
  const done = new Promise<void>((resolve) => app.on((e) => { if (e.type === "turn_end") { app.inbox.close(); resolve(); } }));
  view.send("你好", first);
  await Promise.all([view.run(), done]);

  app.setDefaultWorkspace(b);
  assert.equal(app.workspaceOf(app.getSession(first)), a);
  assert.throws(() => app.setWorkspace(b, app.getSession(first)), /固定/);
  actions.setWorkspace(b, first);
  assert.notEqual(view.selectedId, first);
  assert.equal(app.workspaceOf(app.getSession(view.selectedId)), b);
  view.dispose();
});
