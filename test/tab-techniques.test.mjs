import test from "node:test";
import assert from "node:assert/strict";
import { notate } from "../electron/renderer/rhythm.js";
import { drawNote, fitBars } from "../electron/renderer/tab.js";

test("重听后绘出推弦回落和滑线，缺少同弦落点时保留滑弦提示", () => {
  const score = notate({ firstBeat:0, beatsPerBar:4, capo:0, tuning:[64,59,55,50,45,40], notes:[
    { beat:0, string:3, midi:66, bend:2, tech:["release"] },
    { beat:1, string:4, midi:59, tech:["slide"] },
    { beat:2, string:4, midi:61 },
    { beat:3, string:5, midi:55, tech:["slide"] },
    { beat:4, string:4, midi:59 },
  ] });
  const previous = globalThis.document;
  globalThis.document = { createElementNS:(_, tag) => ({tag, setAttribute(k,v) { this[k]=v; }, append() {}}) };
  try {
    const render = i => {
      const nodes = [];
      drawNote({ append:node => nodes.push(node) }, score, score.notes[i], beat => beat * 50, 44, 240);
      return nodes.filter(n => n.class === "tech" || n.class === "tech-word").map(n => n.textContent ?? n.tag);
    };
    assert.deepEqual(render(0), ["path", "full", "path"]);
    assert.deepEqual(render(1), ["path"]);
    assert.deepEqual(render(3), ["sl."]);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

test("六线谱每行几小节：窄栏放两小节，字不放大", () => {
  assert.deepEqual(fitBars(346, 250, 165), { count:2, width:173 });
  assert.deepEqual(fitBars(346, 250, 240), { count:1, width:346 });
  assert.deepEqual(fitBars(747, 250, 165), { count:3, width:250 });
  assert.deepEqual(fitBars(900, 250, 165).count, 4);
});
