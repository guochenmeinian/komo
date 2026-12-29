import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkBar, explain, readNotes } from "../electron/renderer/backing.js";
import { review } from "../electron/renderer/solo-check.js";

const bars = (list, chords) => list.map((text, i) => {
  const notes = checkBar(i + 1, 4, readNotes(text, i + 1));
  return { bar:i + 1, beats:4, notes, outside:explain(notes, [{ beat:0, name:chords[i % chords.length] }]).outside };
});
test("技能里的示范自己通得过检查", () => {
  const shown = readFileSync(new URL("../skills/write-solo/SKILL.md", import.meta.url), "utf8").match(/^\d "(.+)"$/gm).map(l => l.slice(3, -1));
  assert.equal(shown.length, 4);
  assert.deepEqual(review(bars(shown, ["Am7", "D9"])), []);
});
test("逐小节拆和弦往下跑的一段，说得出毛病", () => {
  const run = ["1:1/12(0.25) 1.25:1/9(0.25) 1.5:2/12(0.25) 2:2/9(0.25) 2.5:3/9(0.25) 3:4/11(0.5) 3.75:4/11(0.25)", "1.5:1/9(0.25) 2:2/11(0.25) 2.25:2/7(0.25) 2.75:3/9(0.25) 3.25:3/6(0.25)", "1:1/12(0.25) 1.75:2/12(0.25) 2.25:2/9(0.25) 3:3/9(0.25) 3.5:4/11(0.25)", "1.25:1/12(0.25) 1.5:1/9(0.25) 2.5:2/9(0.25) 2.75:3/9(0.25) 4:4/11(0.25)"];
  const said = review(bars(run, ["C#m7", "F#9", "C#m7", "C#m7"])).join("\n");
  for (const what of ["动机没有回来", "长音太少", "一直往下走", "几乎全是和弦音"]) assert.match(said, new RegExp(what));
});
test("不到四小节不评", () => assert.deepEqual(review(bars(["1:1/12(0.25)"], ["E"])), []));
