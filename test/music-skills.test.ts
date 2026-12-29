import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Skills } from "../src/memory/skills.js";
import { addMusicSkills } from "../src/music/skills.js";

test("音乐技能不恢复已删除项，保留自定义内容和开关", t => {
  const dir = mkdtempSync(join(tmpdir(),"komo-skills-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const library = new Skills(dir);
  addMusicSkills(library);
  assert.equal(library.list().length,8);
  assert.ok(library.get("score-to-chart"));
  assert.match(library.get("write-solo").body,/自动分页/);
  assert.doesNotMatch(library.get("practise-song").body,/memory_update|0\.5×/);
  library.note("practise-song","保留我的练习方式");
  library.setEnabled("video-context",false);
  library.remove("check-tab");
  addMusicSkills(library);
  assert.equal(library.rev("check-tab"),"");
  assert.match(library.get("practise-song").body,/保留我的练习方式/);
  assert.equal(library.get("video-context").enabled,false);
});
