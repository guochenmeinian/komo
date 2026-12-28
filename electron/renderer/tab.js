// 六线谱：一行几小节，一行一个 SVG。只重画变了的行，扒谱过程中不闪。
const NS = "http://www.w3.org/2000/svg";
const BAR_WIDTH = 220;
const GAP = 11, TOP = 30, HEIGHT = TOP + GAP * 5 + 26, PAD = 14;

const svg = (tag, attrs, text) => {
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

export class TabView {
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
      if (this.layout() !== this.perLine) this.draw(this.score);
      if (this.followResize) this.reveal();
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
      if (note) { this.select(Number(note.dataset.note), note); return; }
      this.select(null);
      if (num) this.on.pick(Number(num.dataset.pick), e.shiftKey);
      else if (bar) {
        const box = bar.querySelector(".hit").getBoundingClientRect(), pad = (PAD + 4) * box.width / BAR_WIDTH;
        const part = Math.max(0, Math.min(0.999, (e.clientX - box.left - pad) / (box.width - pad)));
        this.on.seek(timeAt(this.score.beats, barStart(this.score, Number(bar.dataset.bar)) + part * this.score.beatsPerBar));
      }
    });
  }

  layout() { return Math.max(1, Math.min(7, Math.round((this.root.clientWidth - 48) / BAR_WIDTH))); }

  clear() { this.observer.disconnect(); this.activeNote = null; this.byBar = null; this.lastTime = null; this.root.replaceChildren(); this.lines = []; this.score = null; this.selected = null; }

  draw(score) {
    this.score = score;
    const perLine = this.layout();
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
      const key = JSON.stringify([bars, score.beatsPerBar, score.firstBeat, score.capo, score.tuning, bars.map((b) => byBar.get(b))]);
      if (this.lines[i]?.key === key) continue;
      const previous = this.lines[i]?.el;
      const el = svg("svg", { viewBox: `0 0 ${BAR_WIDTH * perLine} ${HEIGHT}`, class: "line" });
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
  }

  populate(el) {
    const bars = this.pending.get(el);
    if (!bars || el.parentNode !== this.root) return;
    this.pending.delete(el);
    this.observer.unobserve(el);
    const score = this.score, byBar = this.byBar, w = BAR_WIDTH;
    for (const [i, bar] of bars.entries()) {
      const x = i * w, g = svg("g", { "data-bar": bar, class: "bar" }), at = (beat) => x + PAD + (beat - barStart(score, bar)) / score.beatsPerBar * (w - PAD) + 4;
      if (this.bars && bar >= this.bars.from && bar <= this.bars.to) g.classList.add("picked");
      g.append(svg("rect", { x, y: TOP - 12, width: w, height: GAP * 5 + 24, class: "hit" }));
      for (let s = 0; s < 6; s++) g.append(svg("line", { x1: x, x2: x + w, y1: TOP + s * GAP, y2: TOP + s * GAP, class: "string" }));
      for (const at of [x + 0.5, x + w - 0.5]) g.append(svg("line", { x1: at, x2: at, y1: TOP, y2: TOP + GAP * 5, class: "wall" }));
      for (let b = 0; b < score.beatsPerBar; b++) g.append(svg("line", { x1: at(barStart(score, bar) + b), x2: at(barStart(score, bar) + b), y1: TOP + GAP * 5 + 5, y2: TOP + GAP * 5 + 9, class: "tick" }));
      const { notes = [], chords = [] } = byBar.get(bar) ?? {};
      for (const c of chords) g.append(svg("text", { x: at(c.beat) - 4, y: 18, class: "chord" }, c.name));
      for (const n of notes) {
        const label = String(fretOf(score, n)), cx = at(n.beat), cy = TOP + (n.string - 1) * GAP, half = label.length * 3.6 + 2;
        const note = svg("g", { "data-note": n.id, class: n.sure < 0.6 ? "note unsure" : "note" });
        note.append(svg("rect", { x: cx - half, y: cy - 5.5, width: half * 2, height: 11, rx: 3 }), svg("text", { x: cx, y: cy + 4, "text-anchor": "middle" }, label));
        if (n.sure < 0.6) note.append(svg("title", {}, "Uncertain note. Check against the recording."));
        if (n.id === this.selected) { this.activeNote = note; note.classList.add("on"); }
        g.append(note);
      }
      el.append(g);
      const pick = svg("g", { "data-pick": bar, class: "pick" });
      pick.append(svg("rect", { x, y: TOP + GAP * 5 + 10, width: 34, height: 16 }), svg("text", { x: x + 4, y: TOP + GAP * 5 + 22 }, bar), svg("title", {}, "Select bar. Shift-click to extend the selection."));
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
    this.head ??= svg("line", { class: "playhead", y1: TOP - 10, y2: TOP + GAP * 5 + 8 });
    const w = BAR_WIDTH, part = Math.max(0, Math.min(1, (beat - barStart(this.score, bar)) / this.score.beatsPerBar));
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
