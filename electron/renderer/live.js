// Video time is authoritative. Keep only the nearby bars mounted and move
// their shared parent. The neck changes only when a new onset is reached.
import { createFretboard, FRETS } from "./fretboard.js";
import { barOf, barStart, beatAt, beatWidth, drawNote, drawRhythm, fretOf, lastBar, svg, timeAt } from "./tab.js";
// 小节线画在第一拍左边一点，不压着第一个音
const INSET = 13, CHAR = 8.6;

function put(parent, tag, cls, text, x, y) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text != null) node.textContent = text;
  if (x != null) node.style.left = x + "%";
  if (y != null) node.style.top = y + "%";
  parent.append(node);
  return node;
}

export function bindLive({ $, el, seek, select, video, play }) {
  const lane = $("lane"), belt = $("belt"), host = $("neck");
  let score, groups, indexed, harmonies, current, lastGroup, offset, width, barWidth, gap, selection, drag;
  const tiles = new Map();
  const active = new Set();
  let neck, shape;

  function configure(s) {
    drag = position = null;
    score = s;
    tiles.clear();
    active.clear();
    belt.replaceChildren();
    current = lastGroup = offset = undefined;
    indexed = new Map();
    groups = [];
    if (!s) return;
    harmonies = new Map();
    for (const chord of s.chords ?? []) {
      const bar = barOf(s, chord.beat);
      if (!harmonies.has(bar)) harmonies.set(bar, []);
      harmonies.get(bar).push(chord);
    }
    // 有更高的音就多画几品；换了调弦或变调夹，指板跟着换
    const frets = Math.max(FRETS, ...s.notes.map(n => fretOf(s, n)).filter(f => f <= 24)), next = JSON.stringify([frets, s.tuning, s.capo]);
    if (shape !== next) { neck?.remove(); shape = next; neck = createFretboard(host, el, null, { frets, tuning:s.tuning.map(m => m + s.capo) }); }
    const events = s.notes.map(n => {
      const time = n.time ?? timeAt(s.beats, n.beat);
      return { note:n, time, beat:n.beat, string: n.string, fret: fretOf(s, n) };
    }).sort((a, b) => a.time - b.time);
    for (const n of events) {
      let g = groups.at(-1);
      if (!g || n.time - g.time > .028) {
        g = { time: n.time, notes: [] };
        groups.push(g);
      }
      g.notes.push(n);
      const bar = barOf(s, n.beat);
      if (!indexed.has(bar)) indexed.set(bar, []);
      indexed.get(bar).push(n);
    }
    measure();
  }

  /** 指板写和弦音，突出这一小节要弹的音，正在响的加圈 */
  function fingers(t, bar, beat) {
    let lo = 0, hi = groups.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (groups[mid].time <= t) lo = mid + 1;
      else hi = mid;
    }
    // Scores carry attack times but no reliable release times.
    const prev = groups[lo - 1], playing = prev && t - prev.time < .65 ? prev : null, chord = score.chords?.findLast(c => c.beat <= beat + .05)?.name ?? "";
    const key = [2 * lo + Number(!!playing), bar, chord].join("|");
    if (key === lastGroup) return;
    lastGroup = key;
    for (const n of active) n.node?.classList.remove("sounding");
    active.clear();
    for (const n of playing?.notes ?? []) { active.add(n); n.node?.classList.add("sounding"); }
    neck.show(chord, indexed.get(bar) ?? [], playing?.notes ?? [], score.key);
  }

  function range(bars) {
    selection = bars;
    for (const [i, tile] of tiles) tile.classList.toggle("picked", !!bars && i >= bars.from && i <= bars.to);
  }
  function render(t, beat) {
    if (!score) return;
    const bar = barOf(score, beat);
    fingers(t, bar, beat);
    if (!width || lane.hidden) return;
    const size = score.beatsPerBar;
    if (bar !== current) {
      current = bar;
      const radius = Math.ceil(width / barWidth) + 1;
      for (const [i, tile] of tiles) {
        if (Math.abs(i - bar) <= radius) continue;
        for (const n of indexed.get(i) ?? []) n.node = null;
        tile.remove();
        tiles.delete(i);
      }
      for (let i = Math.max(0, bar - radius); i <= Math.min(lastBar(score), bar + radius); i++) {
        if (tiles.has(i)) continue;
        const start = barStart(score, i);
        if (start + size <= 0) continue;
        const tile = put(belt, "div", "measure");
        tiles.set(i, tile);
        tile.style.left = (i - 1) * barWidth - INSET + "px";
        tile.style.width = barWidth + "px";
        put(tile, "small", "number", i);
        for (const chord of harmonies.get(i) ?? []) {
          const name = put(tile, "span", "harmony", chord.label ?? chord.name);
          if (chord.degree) put(name, "small", "level", chord.degree);
          name.style.left = INSET - 5 + (chord.beat - start) * barWidth / size + "px";
        }
        const at = beat => INSET + (beat - start) * barWidth / size, paper = svg("svg", { class:"line" }), marks = score.rhythm?.get(i);
        if (marks) drawRhythm(paper, marks, beat => at(start + beat), 0, gap);
        for (const n of indexed.get(i) ?? []) {
          n.node = drawNote(paper, score, n.note, at, 0, barWidth, gap, CHAR);
          n.node.classList.toggle("sounding", active.has(n));
        }
        tile.append(paper);
      }
      range(selection);
      $("liveBar").textContent = "第 " + Math.max(0, bar) + " / " + lastBar(score) + " 小节";
    }
    const x = width * .32 - (beat - score.firstBeat) * barWidth / size;
    belt.style.transform = "translate3d(" + x + "px,0,0)";
  }
  let position;
  function tick(t, beat) { position = [t, beat]; render(t, beat); }
  /** 小节宽和弦距跟着面板和谱的疏密走，变了就重画 */
  function measure() {
    if (!width || !score) return;
    barWidth = Math.max(215, Math.min(320, width / 4));
    barWidth = Math.round(Math.max(barWidth, Math.min(480, beatWidth(score, CHAR) * score.beatsPerBar)));
    gap = Math.round(Math.max(13, Math.min(18, (lane.clientHeight - 110) / 5)));
    lane.style.setProperty("--gap", gap + "px");
    current = undefined;
    tiles.clear();
    belt.replaceChildren();
    for (const n of groups.flatMap(g => g.notes)) n.node = null;
    if (position) render(...position);
  }
  new ResizeObserver(([entry]) => { width = entry.contentRect.width; measure(); }).observe(lane);

  const at = (x) => drag.beat + (x - drag.left - width * .32) * score.beatsPerBar / barWidth;
  const barAt = x => Math.max(score.firstBeat ? 0 : 1, Math.min(lastBar(score), barOf(score, at(x))));
  lane.onpointerdown = e => {
    if (!score || !position || !width || e.button || !e.isPrimary) return;
    lane.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, left: lane.getBoundingClientRect().left, beat: position[1], previous: selection };
    drag.from = barAt(e.clientX);
    drag.resume = !video.paused;
    video.pause();
  };
  lane.onpointermove = e => {
    if (drag?.id !== e.pointerId || Math.abs(e.clientX - drag.x) < 5) return;
    const end = barAt(e.clientX);
    if (end === drag.end) return;
    drag.end = end;
    range({ from: Math.min(drag.from, end), to: Math.max(drag.from, end) });
  };
  lane.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    if (drag.end == null) seek(timeAt(score.beats, at(e.clientX)));
    else select(selection);
    if (drag.resume) void play();
    drag = null;
  };
  lane.onlostpointercapture = () => {
    if (!drag) return;
    range(drag.previous);
    if (drag.resume) void play();
    drag = null;
  };
  return { configure, tick, range };
}
