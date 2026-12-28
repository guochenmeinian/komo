import assert from "node:assert/strict";
import { studyImages, selectionMarker } from "../src/runtime/study.js";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  const engine = fakeEngine("pi", async () => "ok");
  const app = new App({ root:dataDir, dataDir, channel:"desktop", draftSessions:true, mode:"full",
    engines:{ pi:engine } });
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
  await app.turn('讲讲内容' + selectionMarker + '[{"source":"练习.pdf · 第 1 页","excerpt":"","image":1}]\n\n[attached files]\n- ' + clip, "user", 1);
  assert.deepEqual(engine.inputs[0].images, [{path:clip,data:image.toString("base64")}]);
  assert.match(engine.inputs[0].system, /concrete visible markings/);
  actions.renameSession(view.selectedId, "和弦练习");
  assert.equal(view.snapshot().sessions.find(s => s.id === view.selectedId)?.title, "和弦练习");
});

test("只传当前会话显式引用的谱面，不读取别的会话、普通路径或符号链接", async t => {
  const root = mkdtempSync(join(tmpdir(),"komo-study-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const dir = join(root,"workspaces","attachments","1234abcd");
  mkdirSync(dir,{recursive:true});
  const clip = join(dir,"selection-12345678-1111-2222-3333-123456789abc.png");
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lm6kAAAAASUVORK5CYII=";
  writeFileSync(clip,Buffer.from(data,"base64"));
  const message = (path: string) => '讲讲内容' + selectionMarker + '[{"source":"练习.pdf · 第 1 页","excerpt":"","image":1}]\n\n[attached files]\n- ' + path;
  assert.deepEqual(await studyImages(root,"1234abcd",message(clip)),[{path:clip,data}]);
  assert.deepEqual(await studyImages(root,"1234abcd",clip),[]);
  assert.deepEqual(await studyImages(root,"aaaaaaaa",message(clip)),[]);
  const link = clip.replace("12345678-","87654321-");
  symlinkSync(clip,link);
  await assert.rejects(studyImages(root,"1234abcd",message(link)),/路径无效/);
});
