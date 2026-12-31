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
  assert.equal(engine.inputs[0].metadata?.imageCount,1);
  const stats=app.promptView(app.session).find(p=>p.id==="lastRun")?.text ?? "";
  assert.match(stats,/随消息附图 1 张/);
  assert.doesNotMatch(stats,/练习.pdf|selection-/);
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
  const second = clip.replace("12345678-", "12345679-");
  writeFileSync(second, Buffer.from(data, "base64"));
  const refs = [1, 2].map(image => ({source:"练习.pdf", excerpt:"第 " + image + " 页", image}));
  const both = "讲讲内容" + selectionMarker + JSON.stringify(refs) + "\n\n[attached files]\n- " + clip + "\n- " + second;
  assert.deepEqual(await studyImages(root, "1234abcd", both), [{path:clip,data}, {path:second,data}]);
  assert.deepEqual(await studyImages(root,"1234abcd",clip),[]);
  assert.deepEqual(await studyImages(root,"aaaaaaaa",message(clip)),[]);
  const link = clip.replace("12345678-","87654321-");
  symlinkSync(clip,link);
  await assert.rejects(studyImages(root,"1234abcd",message(link)),/路径无效/);
});

test("记忆只看用户打的字，不带附件路径和谱面正文；笔记引用后面的问题保留", async () => {
  const { questionOf } = await import("../src/runtime/turn-memory.js");
  const pdf = "这里呢" + selectionMarker + JSON.stringify([{source:"练习.pdf",excerpt:"谱面正文",image:1}]) + "\n\n[attached files]\n- /private/test.png";
  assert.equal(questionOf(pdf), "这里呢");
  assert.match(questionOf("「教材」笔记\n笔记原文\n这段适合我吗"), /这段适合我吗/);
});

test("文档区只读取已导入的本机副本，重复导入不会覆盖，索引不能跨目录",async t=>{
  const root=mkdtempSync(join(tmpdir(),"komo-books-")),dataDir=join(root,"data");
  const app=new App({root:dataDir,dataDir,channel:"desktop",draftSessions:true,mode:"full",engines:{pi:fakeEngine("pi",async()=>"ok")}});
  const view=new Conversations(app);
  t.after(()=>{view.dispose();rmSync(root,{recursive:true,force:true});});
  const actions=desktopActions(app,view);
  const original=join(root,"study.pdf");
  writeFileSync(original,"%PDF-1.7");
  const [book]=actions.importBooks([original]);
  writeFileSync(original,"changed");
  assert.throws(()=>actions.importBooks([original]),/已在/);
  assert.equal((await actions.studyFile(book.path)).toString(),"%PDF-1.7");
  const {readPageIndex}=await import("../src/surfaces/desktop/pdf-index.js");
  writeFileSync(original,JSON.stringify({pages:["outside"]}));
  symlinkSync(original,book.path+".index.json");
  await assert.rejects(readPageIndex(book.path),/outside/);
});
