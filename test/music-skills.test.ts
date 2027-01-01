import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Skills } from "../src/memory/skills.js";
import { addMusicSkills } from "../src/music/skills.js";

const library = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(),"komo-skills-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return new Skills(dir);
};

test("随附制谱、编配和检索技能，删掉的不恢复，用户改过的不覆盖", t => {
  const skills = library(t);
  const manifest = join(skills.dir,".music.json");
  writeFileSync(manifest, JSON.stringify(["5d86ddd4a819a07e","write-solo"]));
  addMusicSkills(skills);
  assert.deepEqual(JSON.parse(readFileSync(manifest,"utf8")),["write-solo","arrange","music-research","score"]);
  assert.deepEqual(skills.list().map(s => s.name),["arrange","music-research","score"]);
  skills.note("score","前奏不用写");
  addMusicSkills(skills);
  assert.match(skills.get("score").body,/前奏不用写/);
  skills.remove("score");
  addMusicSkills(skills);
  assert.equal(skills.rev("score"),"");
});

test("以前带的技能：用户改过的留下", t => {
  const skills = library(t);
  mkdirSync(skills.dir,{recursive:true});
  skills.create({name:"read-score",title:"读谱",description:"读谱",body:"我自己改过"});
  writeFileSync(join(skills.dir,".music.json"),JSON.stringify(["read-score"]));
  addMusicSkills(skills);
  assert.equal(skills.get("read-score").body,"我自己改过");
});

test("旧版自定义技能和同名用户技能在升级后仍可用", t => {
  const skills = library(t);
  skills.create({name:"create-backing",description:"旧版自定义找谱",body:"只查本地"});
  skills.create({name:"score",description:"自定义制谱",body:"我的制谱流程"});
  writeFileSync(join(skills.dir,".music.json"),JSON.stringify(["create-backing"]));
  addMusicSkills(skills);
  addMusicSkills(skills);
  assert.equal(skills.get("create-backing").body,"只查本地");
  assert.equal(skills.get("score").body,"我的制谱流程");
  assert.ok(skills.rev("arrange"));
  assert.ok(skills.rev("music-research"));
});
