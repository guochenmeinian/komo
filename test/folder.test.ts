import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createNote, folderRoot, knowledgeHome, moveFile, obsidianVaults, readNote, restoreFile, trashFile, viewFolder, writeNote } from "../src/surfaces/desktop/folder.js";
import { namedIcons } from "../src/surfaces/desktop/icons.js";

function vault(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "komo-vault-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "v/.obsidian"), { recursive: true });
  mkdirSync(join(dir, "v/吉他"));
  writeFileSync(join(dir, "v/吉他/F 和弦.md"), "# F\n");
  writeFileSync(join(dir, "v/谱.pdf"), "x");
  writeFileSync(join(dir, "v/.obsidian/a.md"), "x");
  writeFileSync(join(dir, "secret.md"), "x");
  return { dir, root: folderRoot(join(dir, "v")) };
}

test("列出笔记和资料，跳过隐藏目录，识别 Obsidian 库", async (t) => {
  const { dir, root } = vault(t);
  const view = await viewFolder(root);
  assert.deepEqual([view.notes, view.docs, view.obsidian, view.name], [["吉他/F 和弦.md"], ["谱.pdf"], true, "v"]);
  const list = join(dir, "obsidian.json");
  writeFileSync(list, JSON.stringify({ vaults: { a: { path: root }, b: { path: join(dir, "没有了") } } }));
  assert.deepEqual(await obsidianVaults(list), [{ name: "v", path: root }]);
  assert.deepEqual(await obsidianVaults(join(dir, "none")), []);
});

test("保存只改内容，保留换行格式和 BOM，别处改过就不覆盖", async (t) => {
  const { root } = vault(t), file = join(root, "win.md");
  writeFileSync(file, "\uFEFF# a\r\nb\r\n");
  assert.equal(await readNote(root, "win.md"), "# a\nb\n");
  await writeNote(root, "win.md", "# a\nc\n", "# a\nb\n");
  assert.equal(readFileSync(file, "utf8"), "\uFEFF# a\r\nc\r\n");
  writeFileSync(file, "Obsidian 改的");
  await assert.rejects(writeNote(root, "win.md", "我的", "# a\nc\n"), /别处改过/);
  assert.equal(readFileSync(file, "utf8"), "Obsidian 改的");
});

test("不能读写工作区外、隐藏目录和非文本文件", async (t) => {
  const { dir, root } = vault(t);
  symlinkSync(join(dir, "secret.md"), join(root, "link.md"));
  writeFileSync(join(root, "bin.md"), Buffer.from([0xff, 0xfe, 0x41]));
  for (const path of ["../secret.md", "link.md", ".obsidian/a.md", "谱.pdf", "bin.md"]) {
    await assert.rejects(readNote(root, path), path);
    await assert.rejects(writeNote(root, path, "", "x"), path);
  }
});

test("新建笔记清理名字，不覆盖同名文件", async (t) => {
  const { root } = vault(t);
  assert.equal(await createNote(root, "../今天/练习.md"), "今天 练习.md");
  await assert.rejects(createNote(root, "今天 练习"), /同名/);
  await assert.rejects(createNote(root, "../"), /名字/);
});

test("删除移到 .trash，同名不覆盖，可以放回原处", async (t) => {
  const { root } = vault(t);
  const first = await trashFile(root, "吉他/F 和弦.md");
  assert.deepEqual((await viewFolder(root)).notes, []);
  assert.equal(await createNote(root, "F 和弦", "吉他"), "吉他/F 和弦.md");
  await assert.rejects(restoreFile(first), /同名/);
  const second = await trashFile(root, "吉他/F 和弦.md");
  assert.notEqual(first.to, second.to);
  await restoreFile(first);
  assert.equal(await readNote(root, "吉他/F 和弦.md"), "# F\n");
  await assert.rejects(trashFile(root, "../secret.md"));
  await assert.rejects(trashFile(root, ".obsidian/a.md"));
});

test("新建笔记不能跑到库外面或隐藏目录里", async (t) => {
  const { root } = vault(t);
  for (const dir of ["..", ".obsidian", "没有这个"]) await assert.rejects(createNote(root, "x", dir));
});

test("读 Iconize 图标：Lucide 名字、旧别名、字符和颜色，认不出的跳过", async (t) => {
  const { root } = vault(t);
  assert.deepEqual((await viewFolder(root)).icons, {});
  mkdirSync(join(root, ".obsidian/plugins/obsidian-icon-folder"), { recursive: true });
  writeFileSync(join(root, ".obsidian/plugins/obsidian-icon-folder/data.json"), JSON.stringify({
    settings: { iconColor: null }, "吉他": "LiMusic", "a.md": { iconName: "LiHome", iconColor: "#ff0000" }, "b.md": "↩", "c.md": "LiNoSuchThing", "d.md": "<img>", "e.md": { iconName: "LiCode2", iconColor: "red;x" },
  }));
  const { icons } = await viewFolder(root);
  assert.deepEqual(Object.keys(icons).sort(), ["a.md", "b.md", "e.md", "吉他"].sort());
  assert.match(icons["吉他"].svg!, /^<path /);
  assert.equal(icons["a.md"].color, "#ff0000");
  assert.equal(icons["b.md"].text, "↩");
  assert.equal(icons["e.md"].color, undefined);
  assert.deepEqual(Object.keys(namedIcons(["LiMusic", "Liconstructor", "LiConstructor", 3])), ["LiMusic"]);
});

test("移动笔记到别的文件夹：内容不变，不覆盖同名，不出库", async (t) => {
  const { root } = vault(t);
  assert.equal(await moveFile(root, "吉他/F 和弦.md", ""), "F 和弦.md");
  assert.equal(await readNote(root, "F 和弦.md"), "# F\n");
  await createNote(root, "F 和弦", "吉他");
  await assert.rejects(moveFile(root, "F 和弦.md", "吉他"), /同名/);
  for (const dir of ["..", ".obsidian"]) await assert.rejects(moveFile(root, "谱.pdf", dir));
  assert.equal(await moveFile(root, "谱.pdf", "吉他"), "吉他/谱.pdf");
});

test("默认笔记目录使用同一份 Markdown，文件工具能搜、读、改，编辑器拒绝旧底稿", async t => {
  const { workspaceTools } = await import("../src/tools/workspace.js");
  const { dir } = vault(t), root = join(dir,"workspaces","notes");
  mkdirSync(root,{recursive:true});
  const name = await createNote(root,"练习"), path = join(root,name);
  await writeNote(root,name,"# practice","");
  const tools = workspaceTools({cwd:dir,dataDir:dir});
  const run = (name:string,args:object)=>tools.find(x=>x.name===name)!.run(args,{now:()=>new Date()});
  assert.match(await run("grep",{path:root,pattern:"practice",glob:"*.md"}),/练习.md/);
  assert.match(await run("read",{path}),/# practice/);
  await run("edit",{path,old_text:"# practice",new_text:"# practice\n1645"});
  assert.equal(await readNote(root,name),"# practice\n1645");
  await assert.rejects(writeNote(root,name,"stale","# practice"),/没有覆盖/);
});

test("旧版的教材和笔记搬进同一个知识库文件夹，同名不覆盖，旧教材路径仍可用，再次启动不变", async (t) => {
  const data = mkdtempSync(join(tmpdir(), "komo-knowledge-"));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const books = join(data, "books"), notes = join(data, "workspaces/notes"), home = join(data, "workspaces/knowledge");
  for (const path of [books, join(notes, "和声"), home]) mkdirSync(path, { recursive: true });
  writeFileSync(join(books, "教材.pdf"), "pdf");
  writeFileSync(join(books, "教材.pdf.index.json"), "{}");
  writeFileSync(join(notes, "和声/251.md"), "导音");
  writeFileSync(join(notes, "计划.md"), "旧");
  writeFileSync(join(home, "计划.md"), "新");
  assert.equal(knowledgeHome(data), home);
  assert.equal(knowledgeHome(data), home);
  const view = await viewFolder(home);
  assert.deepEqual([view.notes.sort(), view.docs], [["和声/251.md", "计划 (2).md", "计划.md"].sort(), ["教材.pdf"]]);
  assert.equal(readFileSync(join(home, "计划.md"), "utf8"), "新");
  assert.equal(readFileSync(join(home, "计划 (2).md"), "utf8"), "旧");
  assert.equal(readFileSync(join(books, "教材.pdf"), "utf8"), "pdf");
  await moveFile(home, "教材.pdf", "和声");
  assert.equal(readFileSync(join(home, "和声/教材.pdf.index.json"), "utf8"), "{}");
});
