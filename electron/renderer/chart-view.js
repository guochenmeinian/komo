// 照 iReal Pro 的样子画和弦谱：一行 16 格，根音大、性质小，小节线、反复、跳房子、段落都在谱面上。
import { usesFlats, moveKey, moveName } from "./chord-sheet.js";

const GLYPH = { again1:"\uE500", again2:"\uE501", segno:"\uE047", coda:"\uE048", fermata:"\uE4C0" };
/** C#m7b5 → { root:"C", acc:"♯", quality:"ø7", bass:"" } */
export function chordParts(name) {
  const m = /^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?$/.exec(name);
  if (!m) return { root:name, acc:"", quality:"", bass:"" };
  const sign = s => s ? s === "#" ? "♯" : "♭" : "";
  const quality = m[3].replace(/^m7b5/,"ø7").replace(/^dim/,"°").replace(/maj/,"△").replace(/^aug/,"+").replace(/b(?=\d)/g,"♭").replace(/#(?=\d)/g,"♯");
  return { root:m[1], acc:sign(m[2]), quality, bass:m[4] ? m[4] + sign(m[5]) : "" };
}
export const pretty = name => { const p = chordParts(name); return p.root + p.acc + p.quality + (p.bass && "/" + p.bass); };
// 以根音字高为 1 的大致宽度，太挤的和弦按它缩小
const wide = p => .62 + (p.acc ? .3 : 0) + p.quality.length * .33 + (p.quality.includes("m") ? .18 : 0) + (p.bass ? .2 + p.bass.length * .36 : 0);

/** 排行：每项 { index, col, span }，一行最多 16 格 */
export function layout(blocks) {
  const rows = [];
  let row, used = 16;
  blocks.forEach((b, index) => {
    const span = Math.min(16, Math.max(1, b.span));
    used += b.pad;
    // 新段落另起一行；排不下也换行
    if (!row || used + span > 16) { rows.push(row = { bars:[], gap:rows.length ? Math.min(2, b.gap) : 0 }); used = 0; }
    row.bars.push({ index, col:used, span });
    used += span;
  });
  return rows;
}

function chordNode(el, cell, name) {
  const p = chordParts(name), node = el("span", "ch" + (cell.small ? " small" : "") + (cell.bassOnly ? " bass-only" : ""));
  if (name === "N.C.") { node.classList.add("nc"); node.textContent = "N.C."; return node; }
  if (!cell.bassOnly) {
    node.append(el("b", null, p.root));
    if (p.acc) node.append(el("sup", null, p.acc));
    if (p.quality) node.append(el("i", null, p.quality));
  }
  if (p.bass) node.append(el("em", null, "/" + p.bass));
  return node;
}

/**
 * chart 来自 chord-sheet.js；n 是移调半音数。
 * on: { pick(bar, extend), range(from, to), start(bar) }。返回 { cursor(bar, beat), range(from, to) }
 */
export function drawChart(el, sheet, chart, title, n, on) {
  const key = chart.key || "C", flats = usesFlats(moveKey(key, n)), move = name => moveName(name, n, flats);
  sheet.classList.add("lead-sheet");
  const head = el("header", "lead-head");
  head.append(el("span", null, chart.style && "(" + chart.style + ")"), el("h2", null, title), el("span", null, chart.composer));
  const grid = el("div", "lead-rows"), bars = [], marks = [];
  for (const row of layout(chart.blocks)) {
    const line = el("div", "lead-row" + (row.gap ? " gap" + row.gap : ""));
    row.bars.forEach(({ index, col, span }, place) => {
      const b = chart.blocks[index], node = bars[index] = el("button", "lead-bar l-" + b.left + " r-" + b.right);
      node.type = "button";
      node.dataset.bar = index + 1;
      node.style.gridColumn = col + 1 + " / span " + span;
      node.setAttribute("aria-label", "第 " + (index + 1) + " 小节 " + b.tab);
      if (!place || row.bars[place-1].col + row.bars[place-1].span !== col) node.classList.add("edge");
      if (!place) node.append(el("small", "num", String(index + 1)));
      const above = el("span", "above");
      if (b.section) above.append(el("strong", "section", b.section));
      if (b.segno) above.append(el("span", "glyph", GLYPH.segno));
      if (b.coda === "before") above.append(el("span", "glyph", GLYPH.coda));
      if (b.ending) above.append(el("span", "ending", b.ending + "."));
      for (const t of b.texts) above.append(el("span", "words", t));
      if (above.childNodes.length) node.append(above);
      if (b.coda === "after") node.append(el("span", "glyph coda-end", GLYPH.coda));
      if (b.ending) node.classList.add("in-ending");
      if (b.meter) { const t = el("span", "meter"); t.append(el("b", null, String(b.meter[0])), el("b", null, String(b.meter[1]))); node.append(t); }
      if (b.again) node.append(el("span", "glyph again" + (b.again === 2 ? " two" : ""), GLYPH["again" + b.again]));
      const shown = b.cells.filter(c => c.name || c.alt || c.slash);
      shown.forEach((c, i) => {
        const room = ((shown[i+1]?.slot ?? span) - c.slot), cell = el("span", "cell" + (i ? "" : " first"));
        cell.dataset.beat = c.beat;
        cell.style.left = c.slot / span * 100 + "%";
        cell.style.width = room / span * 100 + "%";
        if (c.slash) cell.append(el("span", "slash", "/"));
        if (c.name) {
          const name = move(c.name), node = chordNode(el, c, name);
          // 一格 = 行宽 / 16 ≈ 1.72 个根音字高
          const fit = Math.min(1, room * 1.62 / wide(chordParts(name)));
          if (fit < 1 && !c.bassOnly) node.style.fontSize = Math.max(.5, fit) + "em";
          if (c.name !== "N.C.") cell.title = pretty(name);
          cell.append(node);
          if (c.name !== "N.C.") { const d = el("small", "degree"); marks.push([d, name, c.bassOnly]); cell.append(d); }
        }
        if (c.alt) cell.append(el("span", "alt", c.alt.split(" ").map(x => pretty(move(x))).join(" ")));
        if (b.fermata && !i) cell.append(el("span", "glyph fermata", GLYPH.fermata));
        node.append(cell);
      });
      line.append(node);
    });
    grid.append(line);
  }
  sheet.append(head, grid);

  const barAt = target => Number(target?.closest?.(".lead-bar")?.dataset.bar) || 0;
  let drag;
  grid.onpointerdown = e => { const bar = barAt(e.target); if (!e.button && bar) drag = { bar, end:bar, id:e.pointerId }; };
  grid.onpointermove = e => {
    if (drag?.id !== e.pointerId || !(e.buttons & 1)) return;
    const bar = barAt(document.elementFromPoint(e.clientX, e.clientY));
    if (!bar || bar === drag.end) return;
    if (!drag.moved) { drag.moved = true; grid.setPointerCapture(e.pointerId); }
    drag.end = bar;
    range(Math.min(drag.bar, bar), Math.max(drag.bar, bar));
  };
  let swallow = false;
  grid.onpointerup = () => { if (drag?.moved) { swallow = true; setTimeout(() => { swallow = false; }); on.range(Math.min(drag.bar, drag.end), Math.max(drag.bar, drag.end)); } drag = null; };
  grid.onpointercancel = () => { drag = null; };
  grid.onclick = e => { const bar = barAt(e.target); if (bar && !swallow) on.pick(bar, e.shiftKey); };
  grid.ondblclick = e => { const bar = barAt(e.target); if (bar) on.start(bar); };

  let now, lit;
  function range(from, to) { bars.forEach((node, i) => node.setAttribute("aria-pressed", String(!!from && i + 1 >= from && i + 1 <= to))); }
  function cursor(bar, beat = 0) {
    const node = bars[bar-1];
    if (node !== now) { now?.classList.remove("sounding"); now = node; now?.classList.add("sounding"); }
    const cell = node && [...node.querySelectorAll(".cell")].findLast(c => Number(c.dataset.beat) <= beat + .02);
    if (cell !== lit) { lit?.classList.remove("lit"); lit = cell; lit?.classList.add("lit"); }
    return node;
  }
  /** of(和弦名, 是否只写低音) 返回级数，空的就不显示 */
  function degrees(of) { for (const [node, name, bassOnly] of marks) node.textContent = of(name, bassOnly); sheet.classList.toggle("with-degrees", marks.some(([node]) => node.textContent)); }
  return { cursor, range, degrees };
}
