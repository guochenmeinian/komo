import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Skills } from "../src/memory/skills.js";
import { musicDesk } from "../src/music/desk.js";
import { REPO } from "../src/shared/paths.js";
import { addMusicSkills } from "../src/music/skills.js";

const library = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(),"komo-skills-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return new Skills(dir);
};

test("随附编配和读谱技能，删掉的不恢复，用户改过的不覆盖", t => {
  const skills = library(t);
  addMusicSkills(skills);
  assert.deepEqual(skills.list().map(s => s.name),["create-backing","interactive-arrangement","score-to-chart"]);
  skills.note("score-to-chart","前奏不用写");
  addMusicSkills(skills);
  assert.match(skills.get("score-to-chart").body,/前奏不用写/);
  skills.remove("score-to-chart");
  addMusicSkills(skills);
  assert.equal(skills.rev("score-to-chart"),"");
});

test("以前带的技能：用户改过的留下", t => {
  const skills = library(t);
  mkdirSync(skills.dir,{recursive:true});
  skills.create({name:"read-score",title:"读谱",description:"读谱",body:"我自己改过"});
  writeFileSync(join(skills.dir,".music.json"),JSON.stringify(["read-score"]));
  addMusicSkills(skills);
  assert.equal(skills.get("read-score").body,"我自己改过");
});

test("技能里提到的工具都存在", () => {
  const real = new Set([...musicDesk().tools(() => "s").map(t => t.name),"memory","skill_save"]);
  for (const s of new Skills(join(REPO,"skills")).list())
    for (const [name] of s.body.matchAll(/\b(?:score_(?!to)|chart_|practice_|ireal_|song_|skill_)\w+/g)) assert.ok(real.has(name),`${s.name} 用了不存在的 ${name}`);
});
