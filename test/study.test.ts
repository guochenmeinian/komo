import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { App } from "../src/runtime/app.js";
import { Conversations } from "../src/surfaces/conversations.js";
import { desktopActions } from "../src/surfaces/desktop/runtime.js";
import { fakeEngine } from "./fake-engine.js";

test("资料阅读仅接受已导入附件和工作目录文件，选区保存到当前会话", async t => {
  const dir = mkdtempSync(join(tmpdir(), "komo-study-"));
  const dataDir = join(dir, "data");
  const app = new App({ root:dataDir, dataDir, channel:"desktop", draftSessions:true, mode:"full",
    engines:{ pi:fakeEngine("pi", async () => "ok") } });
  const view = new Conversations(app);
  t.after(() => { view.dispose(); rmSync(dir, { recursive:true, force:true }); });
  const actions = desktopActions(app, view);
  const path = join(dir, "practice.tab");
  writeFileSync(path, "Practice log");
  await assert.rejects(actions.studyFile(path));
  const [file] = actions.attach([path], view.selectedId);
  assert.equal((await actions.studyFile(file.path)).toString(), "Practice log");
  const outside = join(dir, "other.pdf");
  writeFileSync(outside, "not in library");
  symlinkSync(outside, file.path + ".pdf");
  await assert.rejects(actions.studyFile(file.path + ".pdf"));
  await assert.rejects(actions.studyClip(view.selectedId, Buffer.from("invalid")));
  const image = Buffer.from("89504e470d0a1a0a", "hex");
  const clip = await actions.studyClip(view.selectedId, image);
  assert.ok(clip.startsWith(join(dataDir, "workspaces", "attachments", view.selectedId) + "/"));
  await assert.rejects(actions.studyFile(clip));
});
