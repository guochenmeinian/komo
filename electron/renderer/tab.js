// 六线谱：一行几小节，一行一个 SVG。只重画变了的行，扒谱过程中不闪。
import { beams, bendText } from "./rhythm.js";
const NS = "http://www.w3.org/2000/svg";
const GAP = 11, PAD = 14;
/** 音符数字占的半宽 */
const label = (s, n) => n.tech?.includes("dead") ? "×" : n.tech?.includes("harmonic") ? "‹" + fretOf(s, n) + "›" : String(fretOf(s, n));
// 带节奏的谱：弦上方留给推弦箭头，下方留给符干
const PLAIN = { width:220, top:30, height:30 + GAP * 5 + 26 }, FULL = { width:250, top:44, height:44 + GAP * 5 + 44 };
const REST = { whole:"\ue4e3", half:"\ue4e4", quarter:"\ue4e5", eighth:"\ue4e6", sixteenth:"\ue4e7", thirty:"\ue4e8" };

export const svg = (tag, attrs, text) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};

export const barOf = (s, beat) => Math.floor((beat - s.firstBeat) / s.beatsPerBar + 1e-6) + 1;
export const barStart = (s, bar) => s.firstBeat + (bar - 1) * s.beatsPerBar;
export const lastBar = (s) => Math.max(1, barOf(s, s.beats.length - 1));
export const fretOf = (s, n) => n.midi - s.tuning[n.string - 1] - s.capo;

export function timeAt(beats, beat) {
  const i = Math.max(0, Math.min(beats.length - 2, Math.floor(beat)));
  return beats[i] + (beat - i) * (beats[i + 1] - beats[i]);
}
export function beatAt(beats, time) {
  let lo = 0, hi = beats.length - 2;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (beats[mid] <= time) lo = mid; else hi = mid - 1; }
  return lo + (time - beats[lo]) / (beats[lo + 1] - beats[lo]);
}

/** 一拍至少要多宽，同一根弦上挨着的两个数字才不会叠。最密的那百分之二不算，免得整首被拉开 */
export function beatWidth(s, char = 7.2) {
  const last = [], needs = [];
  for (const n of [...s.notes].sort((a, b) => a.beat - b.beat)) {
    const half = label(s, n).length * char / 2 + 2, prior = last[n.string];
    if (prior && n.beat - prior.beat > .01) needs.push((prior.half + half + 1) / (n.beat - prior.beat));
    last[n.string] = { beat:n.beat, half };
  }
  return needs.sort((a, b) => b - a)[Math.floor(needs.length * .02)] ?? 0;
}

/** 一个音：品位数字加技巧。at 把拍换成横坐标，edge 是小节右边 */
export function drawNote(g, score, n, at, top, edge, gap = GAP, char = 7.2) {
  const text = label(score, n), cx = at(n.beat), cy = top + (n.string - 1) * gap, half = text.length * char / 2 + 2, tall = char * .76;
  const note = svg("g", { "data-note": n.id, class: n.sure < 0.6 ? "note unsure" : "note" });
  note.append(svg("rect", { x: cx - half, y: cy - tall, width: half * 2, height: tall * 2, rx: 3 }), svg("text", { x: cx, y: cy + char * .56, "text-anchor": "middle" }, text));
  if (n.sure < 0.6) note.append(svg("title", {}, "这个音拿不准，对照原声听一下"));
  g.append(note);
  if (n.bend || n.tech) technique(g, n, cx, cy, half, at(n.to?.beat ?? n.beat + (n.long ?? 1)), edge, top);
  return note;
}
/** 符干朝下：四分整根，二分半根，八分以下加符杠或符尾 */
export function drawRhythm(g, marks, at, head, gap = GAP) {
  const top = head + gap * 5 + 9, foot = top + 17, x = m => at(m.beat * (m.scale ?? 1)), line = (x1, y1, x2, y2, cls = "stem") => g.append(svg("line", { x1, y1, x2, y2, class:cls }));
  for (const group of beams(marks)) {
    group.forEach((m, i) => {
      const cx = x(m);
      if (m.rest) {
        g.append(svg("text", { x:cx, y:head + gap * 2.5 + (m.shape === "whole" ? -4 : 2), "text-anchor":"middle", class:"rest" }, REST[m.shape]));
        if (m.dot) g.append(svg("circle", { cx:cx + 8, cy:head + gap * 2.5 - 2, r:1.4, class:"dot" }));
        return;
      }
      if (m.tie) { const prior = marks[marks.indexOf(m) - 1], a = x(prior); g.append(svg("path", { d:`M${a + 2} ${foot + 4} Q${(a + cx) / 2} ${foot + 9} ${cx - 2} ${foot + 4}`, class:"arc" })); }
      if (m.shape !== "whole") line(cx, m.shape === "half" ? top + 8 : top, cx, foot);
      if (m.dot) g.append(svg("circle", { cx:cx + 4.5, cy:foot - (m.beams ? 9 : 2), r:1.4, class:"dot" }));
      for (let k = 0; k < m.beams; k++) {
        const y = foot - k * 4.5, next = group[i+1], prior = group[i-1];
        if (group.length === 1) line(cx, y, cx + 6, y - 5, "flag");
        else if (next?.beams > k) line(cx, y, x(next), y, "beam");
        else if (!(prior?.beams > k)) line(cx, y, cx + (prior ? -6 : 6), y, "beam");
      }
    });
  }
  // 三连音按拍标一次
  for (const beat of new Set(marks.filter(m => m.triplet).map(m => Math.floor(m.beat + .03)))) {
    const inside = marks.filter(m => m.triplet && Math.floor(m.beat + .03) === beat);
    g.append(svg("text", { x:(x(inside[0]) + x(inside.at(-1))) / 2, y:foot + 12, "text-anchor":"middle", class:"triplet" }, "3"));
  }
}
/** 推弦、滑音、连线、揉弦。next 是同一根弦上下一个音的位置，edge 是小节右边 */
function technique(g, n, x, y, half, next, edge, top) {
  const has = t => n.tech?.includes(t), path = d => g.append(svg("path", { d, class:"tech" })), word = (at, text, row = top - 7) => g.append(svg("text", { x:at, y:row, "text-anchor":"middle", class:"tech-word" }, text));
  const reach = Math.min(next, edge + PAD + 4);
  let clear = x - 2;
  if (n.bend) {
    const tip = top - 9, right = x + half + 7;
    path(`M${x + half} ${y} Q${right} ${y} ${right} ${tip}`);
    g.append(svg("path", { d:`M${right - 3} ${tip + 4} L${right} ${tip - 1} L${right + 3} ${tip + 4} Z`, class:"head" }));
    word(right, bendText(n.bend), tip - 4);
    clear = right + 7;
    if (has("release")) {
      const back = Math.min(right + 13, Math.max(right + 8, reach - half - 2));
      path(`M${right} ${tip} Q${back} ${tip} ${back} ${y - 5}`);
      g.append(svg("path", { d:`M${back - 3} ${y - 8} L${back} ${y - 3} L${back + 3} ${y - 8} Z`, class:"head" }));
      clear = back + 5;
    }
  }
  if (n.to && has("legato")) {
    const a = x + 2, b = reach - 2, up = y - 7;
    path(`M${a} ${up} Q${(a + b) / 2} ${up - 6} ${b} ${up}`);
    word((a + b) / 2, n.to.up ? "H" : "P");
  }
  if (n.to && has("slide")) { const d = n.to.up ? 3.5 : -3.5; path(`M${x + half + 1} ${y + d} L${Math.max(x + half + 5, reach - half - 1)} ${y - d}`); }
  // 未找到同弦目标音时，保留滑弦提示，不猜方向或落点。
  if (!n.to && has("slide")) word(x, "sl.");
  if (has("slide_in")) path(`M${x - half - 8} ${y + 4} L${x - half - 1} ${y - 1}`);
  if (has("slide_out")) path(`M${x + half + 1} ${y - 1} L${x + half + 9} ${y + 4}`);
  if (has("vibrato")) {
    const wide = Math.max(12, Math.min(reach, edge) - clear - 8);
    let d = `M${clear} ${top - 8}`;
    for (let i = 0; i < Math.floor(wide / 6); i++) d += ` q1.5 -4 3 0 t3 0`;
    path(d);
  }
  if (has("palm")) word(x + 4, "P.M.");
}

/** 和弦名和级数并排要多宽：两个和弦挨得近时小节要宽一点 */
function chordWidth(score) {
  let most = 0;
  const end = c => barStart(score, barOf(score, c.beat)) + score.beatsPerBar;
  score.chords.forEach((c, i) => {
    const long = (c.label ?? c.name).length * 9 + (c.degree ? 7 + c.degree.length * 7 : 0) + 8, next = score.chords[i + 1];
    most = Math.max(most, long * score.beatsPerBar / (Math.min(end(c), next?.beat ?? Infinity) - c.beat));
  });
  return most;
}
/** 宽 room 里一行放几小节、每小节多宽。字号不放大：有富余就把小节拉宽；只放得下一小节时，内容不挤就缩窄些放两小节 */
export function fitBars(room, width, least) {
  let count = Math.max(1, Math.min(7, Math.round(room / width)));
  if (count === 1 && room / 2 >= least) count = 2;
  return { count, width:count === 2 && room / 2 < width ? Math.max(least, Math.floor(room / 2)) : Math.max(width, Math.floor(room / count)) };
}

export class TabView {
  size = PLAIN;

  constructor(root, on) {
    this.root = root; this.on = on; this.lines = []; this.selected = null; this.bars = null;
    // 空 SVG 保持行高和滚动位置。优先填充首屏，其余行靠近视口时再创建音符。
    this.pending = new WeakMap();
    this.observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) this.populate(target);
      }
    }, { root, rootMargin: "650px 0px" });
    // Capture visibility before reflow. Measuring the old SVG at its new width
    // would lose the playhead when closing the drawer doubles the row height.
    this.followResize = true;
    this.visibility = new IntersectionObserver((entries) => {
      this.followResize = entries.at(-1).isIntersecting;
    }, { root });
    new ResizeObserver(() => {
      if (!this.score || root.hidden) return;
      // 宽度每帧都在变时先随 SVG 缩放，停下来再重排
      const settle = () => {
        if (!this.score || root.hidden) return;
        const next = this.layout();
        if (next.count !== this.perLine || next.width !== this.size.width) this.draw(this.score);
        if (this.followResize) this.reveal();
      };
      clearTimeout(this.settling);
      if (this.perLine) this.settling = setTimeout(settle, 90); else settle();
    }).observe(root);
    const barAt = (target) => {
      const data = target?.closest("[data-bar], [data-pick]")?.dataset;
      return data && Number(data.bar ?? data.pick);
    };
    let drag, dragged = false;
    root.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      drag = null;
      dragged = false;
      const start = barAt(e.target);
      if (start != null) drag = { start, id: e.pointerId, previous: this.bars };
    });
    root.addEventListener("pointermove", (e) => {
      if (drag?.id !== e.pointerId || !(e.buttons & 1)) return;
      const end = barAt(document.elementFromPoint(e.clientX, e.clientY));
      if (end == null || end === drag.end || (!dragged && end === drag.start)) return;
      if (!dragged) root.setPointerCapture(e.pointerId);
      dragged = true;
      drag.end = end;
      this.range({ from: Math.min(drag.start, end), to: Math.max(drag.start, end) });
    });
    const finish = (e) => {
      if (drag?.id !== e.pointerId) return;
      const { previous } = drag;
      drag = null;
      if (!dragged) return;
      if (e.type === "pointerup") {
        this.select(null);
        this.on.pickRange(this.bars);
      } else this.range(previous);
    };
    root.addEventListener("pointerup", finish);
    root.addEventListener("pointercancel", finish);
    root.addEventListener("lostpointercapture", finish);
    root.addEventListener("click", (e) => {
      if (dragged && e.detail) return;
      const note = e.target.closest("[data-note]"), num = e.target.closest("[data-pick]"), bar = e.target.closest("[data-bar]");
      if (note) { this.select(Number(note.dataset.note), note); this.on.note?.(this.selected); return; }
      this.select(null);
      if (num) this.on.pick(Number(num.dataset.pick), e.shiftKey);
      else if (bar) {
        const box = bar.querySelector(".hit").getBoundingClientRect(), pad = (PAD + 4) * box.width / this.size.width;
        const part = Math.max(0, Math.min(0.999, (e.clientX - box.left - pad) / (box.width - pad)));
        const beat = barStart(this.score, Number(bar.dataset.bar)) + part * this.score.beatsPerBar;
        if (this.on.place) {
          const y = this.size.top - 12 + (e.clientY - box.top) / box.height * (GAP * 5 + 24);
          this.on.place(beat, Math.max(1, Math.min(6, Math.round((y - this.size.top) / GAP) + 1)));
        } else this.on.seek(timeAt(this.score.beats, beat));
      }
    });
  }

  layout() { return fitBars(this.root.clientWidth - 48, this.base.width, this.base.least); }

  clear() { this.observer.disconnect(); this.activeNote = null; this.byBar = null; this.lastTime = null; this.root.replaceChildren(); this.lines = []; this.score = null; this.selected = null; }

  draw(score) {
    this.score = score;
    // 没有音的谱没有时值，用紧凑的版式；音密的谱小节加宽
    const base = score.rhythm ? FULL : PLAIN, width = Math.max(base.width, Math.min(base.width * 1.6, Math.ceil((beatWidth(score) * score.beatsPerBar + PAD) / 25) * 25));
    if (this.size.top !== base.top) { this.head?.remove(); this.head = null; }
    this.base = { width, least:Math.max(165, Math.min(width, Math.ceil(Math.max(chordWidth(score), beatWidth(score) * score.beatsPerBar + PAD)))) };
    const fit = this.layout(), perLine = fit.count;
    this.size = { ...base, width:fit.width };
    if (perLine !== this.perLine) { this.observer.disconnect(); this.root.replaceChildren(); this.lines = []; this.perLine = perLine; }
    const byBar = this.byBar = new Map();
    const put = (kind, x) => { const b = barOf(score, x.beat); if (!byBar.has(b)) byBar.set(b, { notes: [], chords: [] }); byBar.get(b)[kind].push(x); };
    for (const n of score.notes) put("notes", n);
    for (const c of score.chords) put("chords", c);
    // 弱起的音在第 0 小节
    this.first = byBar.has(0) ? 0 : 1;
    const count = Math.ceil((lastBar(score) - this.first + 1) / perLine);
    while (this.lines.length > count) {
      const { el } = this.lines.pop();
      this.observer.unobserve(el);
      el.remove();
    }
    for (let i = 0; i < count; i++) {
      const bars = Array.from({ length: perLine }, (_, k) => this.first + i * perLine + k).filter((b) => b <= lastBar(score));
      const key = JSON.stringify([fit.width, bars, score.beatsPerBar, score.firstBeat, score.capo, score.tuning, bars.map((b) => [byBar.get(b), score.rhythm?.get(b)])]);
      if (this.lines[i]?.key === key) continue;
      const previous = this.lines[i]?.el;
      const el = svg("svg", { viewBox: `0 0 ${this.size.width * perLine} ${this.size.height}`, class: "line" });
      this.pending.set(el, bars);
      if (previous) {
        this.observer.unobserve(previous);
        previous.replaceWith(el);
      } else this.root.append(el);
      this.lines[i] = { key, el, bars };
      if (i < 6 || (previous && previous.childElementCount)) this.populate(el);
      else this.observer.observe(el);
    }
    if (this.lastTime != null) this.cursor(this.lastTime, false);
    this.on.drawn?.();
  }

  /** 编辑光标：某一拍、某根弦上的小框。返回这个框，好在旁边放按钮 */
  mark(beat, string) {
    this.caret?.remove();
    this.caret = null;
    if (beat == null || !this.lines.length) return null;
    const bar = barOf(this.score, beat), line = this.lines[Math.floor((bar - this.first) / this.perLine)];
    if (!line) return null;
    this.populate(line.el);
    const x = (bar - this.first) % this.perLine * this.size.width + PAD + (beat - barStart(this.score, bar)) / this.score.beatsPerBar * (this.size.width - PAD) + 4;
    this.caret = svg("rect", { x:x - 8, y:this.size.top + (string - 1) * GAP - 7, width:16, height:14, rx:4, class:"caret" });
    line.el.append(this.caret);
    return this.caret;
  }

  populate(el) {
    const bars = this.pending.get(el);
    if (!bars || el.parentNode !== this.root) return;
    this.pending.delete(el);
    this.observer.unobserve(el);
    const score = this.score, byBar = this.byBar, w = this.size.width;
    for (const [i, bar] of bars.entries()) {
      const x = i * w, g = svg("g", { "data-bar": bar, class: "bar" }), at = (beat) => x + PAD + (beat - barStart(score, bar)) / score.beatsPerBar * (w - PAD) + 4;
      if (score.differences?.has(bar)) g.classList.add("arranged");
      if (this.bars && bar >= this.bars.from && bar <= this.bars.to) g.classList.add("picked");
      g.append(svg("rect", { x, y: this.size.top - 12, width: w, height: GAP * 5 + 24, class: "hit" }));
      for (let s = 0; s < 6; s++) g.append(svg("line", { x1: x, x2: x + w, y1: this.size.top + s * GAP, y2: this.size.top + s * GAP, class: "string" }));
      for (const at of [x + 0.5, x + w - 0.5]) g.append(svg("line", { x1: at, x2: at, y1: this.size.top, y2: this.size.top + GAP * 5, class: "wall" }));
      const marks = score.rhythm?.get(bar);
      if (marks) drawRhythm(g, marks, beat => at(barStart(score, bar) + beat), this.size.top);
      else for (let b = 0; b < score.beatsPerBar; b++) g.append(svg("line", { x1: at(barStart(score, bar) + b), x2: at(barStart(score, bar) + b), y1: this.size.top + GAP * 5 + 5, y2: this.size.top + GAP * 5 + 9, class: "tick" }));
      const { notes = [], chords = [] } = byBar.get(bar) ?? {};
      for (const c of chords) {
        const name = svg("text", { x: at(c.beat) - 4, y: 18, class: "chord" }, c.label ?? c.name);
        if (c.degree) name.append(svg("tspan", { dx: 7, class: "level" }, c.degree));
        g.append(name);
      }
      for (const n of notes) {
        const note = drawNote(g, score, n, at, this.size.top, x + w);
        if (n.id === this.selected) { this.activeNote = note; note.classList.add("on"); }
      }
      el.append(g);
      const pick = svg("g", { "data-pick": bar, class: "pick" });
      pick.append(...(score.rhythm ? [svg("rect", { x, y:this.size.top - 26, width:15, height:18 }), svg("text", { x:x + 1, y:this.size.top - 14 }, bar)] : [svg("rect", { x, y: this.size.height - 16, width: 34, height: 16 }), svg("text", { x: x + 4, y: this.size.height - 4 }, bar)]), svg("title", {}, "Select bar. Shift-click to extend the selection."));
      el.append(pick);
    }
  }

  select(id, target) {
    this.activeNote?.classList.remove("on");
    this.selected = id;
    this.activeNote = target;
    target?.classList.add("on");
    if (id !== null) this.root.focus({ preventScroll: true });
  }
  range(bars) {
    this.bars = bars;
    for (const el of this.root.querySelectorAll(".bar")) { const b = Number(el.dataset.bar); el.classList.toggle("picked", !!this.bars && b >= this.bars.from && b <= this.bars.to); }
  }

  reveal() { this.followResize = true; this.head?.parentNode?.scrollIntoView({ block: "nearest", behavior: "instant" }); }

  cursor(time, follow, position) {
    this.lastTime = time;
    if (!this.score || !this.lines.length) return;
    const beat = position ?? beatAt(this.score.beats, time), bar = Math.max(this.first, Math.min(lastBar(this.score), barOf(this.score, beat)));
    const line = this.lines[Math.floor((bar - this.first) / this.perLine)];
    if (!line) return;
    this.head ??= svg("line", { class: "playhead", y1: this.size.top - 10, y2: this.size.top + GAP * 5 + 8 });
    const w = this.size.width, part = Math.max(0, Math.min(1, (beat - barStart(this.score, bar)) / this.score.beatsPerBar));
    const x = (bar - this.first) % this.perLine * w + PAD + part * (w - PAD) + 4;
    this.head.setAttribute("transform", `translate(${x} 0)`);
    if (this.head.parentNode !== line.el) {
      this.populate(line.el);
      line.el.prepend(this.head);
      this.visibility.observe(this.head);
      if (follow) line.el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
}
