// 全指板的和弦音：每个点写它是和弦的几度，根音单独一个颜色，正在按的音加一圈。
// 点只建一次，换和弦时原地改字、淡入淡出，不重画。
import { chordTones, interval, parseChord, TUNING } from "./chords.js";

export const FRETS = 18;
const INLAYS = [3,5,7,9,12,15,17];
/** 整块指板上的和弦音，认不出的和弦返回空 */
export function toneMap(name) {
  const chord = parseChord(name ?? "");
  if (!chord) return [];
  const tones = chordTones(chord);
  return TUNING.flatMap((open, i) => Array.from({ length:FRETS + 1 }, (_, fret) => ({ string:i + 1, fret, midi:open + fret })))
    .filter(n => tones.has(n.midi % 12)).map(({ midi, ...n }) => ({ ...n, label:interval(midi, chord) }));
}

/** pick(string, fret)：点了指板上的一格 */
export function createFretboard(host, el, pick) {
  const unit = 100 / (FRETS + 1), dots = new Map();
  let drawn, ringed = [];
  const put = (cls, text, x, y) => { const node = el("span", cls, text); if (x != null) node.style.left = x + "%"; if (y != null) node.style.top = y + "%"; host.append(node); return node; };
  ["E","B","G","D","A","E"].forEach((name, i) => { put("fb-name", name, null, i * 20); put("fb-string", "", null, i * 20); });
  for (let f = 0; f <= FRETS; f++) { put("fb-number" + (INLAYS.includes(f) ? " inlay" : ""), String(f), (f + .5) * unit); put(f ? "fb-fret" : "fb-fret nut", "", (f + 1) * unit); }
  for (const f of INLAYS) for (const y of f === 12 ? [30, 70] : [50]) put("fb-inlay", "", (f + .5) * unit, y);
  for (let string = 1; string <= 6; string++) for (let f = 0; f <= FRETS; f++) dots.set(string + "/" + f, put("fb-dot", "", (f + .5) * unit, (string - 1) * 20));
  host.setAttribute("role", "img");
  host.onpointerdown = e => {
    if (e.button) return;
    e.preventDefault();
    const box = host.getBoundingClientRect();
    const fret = Math.floor((e.clientX - box.left) / box.width * (FRETS + 1)), string = Math.round((e.clientY - box.top) / box.height * 5) + 1;
    if (fret >= 0 && fret <= FRETS && string >= 1 && string <= 6) pick(string, fret);
  };
  function set(node, label, cls) {
    node.textContent = label;
    node.className = "fb-dot on" + cls + (label.length > 2 ? " long" : "");
  }
  return {
    /** notes 是此刻按着的音；不属于和弦的画成空心，过去就消失 */
    show(name, notes = []) {
      const now = notes.filter(n => n.fret <= FRETS).map(n => n.string + "/" + n.fret).sort();
      if (name === drawn && now.join() === ringed.join()) return;
      const chord = parseChord(name ?? ""), tones = new Map(toneMap(name).map(n => [n.string + "/" + n.fret, n.label]));
      for (const [key, node] of dots) {
        const label = tones.get(key), on = now.includes(key), ring = on ? " sounding" : "";
        if (label) set(node, label, (label === "R" ? " root" : "") + ring);
        else if (on) { const [s, f] = key.split("/").map(Number); set(node, chord ? interval(TUNING[s-1] + f, chord) : "", " passing" + ring); }
        // 淡出时留着原来的字和颜色
        else node.classList.remove("on", "sounding");
      }
      drawn = name;
      ringed = now;
      host.setAttribute("aria-label", (name ?? "") + " 的和弦音");
    },
  };
}
