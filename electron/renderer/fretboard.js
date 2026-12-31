// 手绘的指板：品距越往上越窄，但比真琴收得缓，高把位也放得下字，圆点按在品丝前面。写每个和弦音是几度，根音单独一个颜色，正在按的音加一圈。
// 琴身只在宽度变化时重画；圆点只建一次，换和弦时原地改字、淡入淡出。
import { chordTones, interval, noteName, pitchOf, parseChord, TUNING } from "./chords.js";

export const FRETS = 18;
const INLAYS = [3,5,7,9,12,15,17,19,21];
/** 弦枕的位置，左边留给空弦 */
const NUT = .05;
/** 每升多少品，品距减半。真琴是 12，那样第 18 品只有第 1 品的 37%，圆点会挤在一起；28 时是 66% */
const HALF = 28;
/** 第 f 品品丝在整条指板上的位置，0–1 */
export const fretAt = (f, frets = FRETS) => NUT + (1 - NUT) * (1 - 2 ** (-f / HALF)) / (1 - 2 ** (-frets / HALF));
/** 点在横向 x（0–1）处，是第几品 */
export const fretFrom = (x, frets = FRETS) => { if (x < NUT) return 0; let f = 1; while (f < frets && x > fretAt(f, frets)) f++; return f; };
/** 琴颈靠弦枕那头窄一点：第 string 弦在 x 处的高度，0–1 */
const PINCH = .07;
const stringAt = (string, x) => { const pinch = PINCH * (1 - x); return pinch + (string - 1) / 5 * (1 - 2 * pinch); };

/** 整块指板上的和弦音，认不出的和弦返回空 */
export function toneMap(name, tuning = TUNING, frets = FRETS) {
  const chord = parseChord(name ?? "");
  if (!chord) return [];
  const tones = chordTones(chord);
  return tuning.flatMap((open, i) => Array.from({ length:frets + 1 }, (_, fret) => ({ string:i + 1, fret, midi:open + fret })))
    .filter(n => tones.has(n.midi % 12)).map(({ midi, ...n }) => ({ ...n, label:interval(midi, chord) }));
}

/** 可选的音阶：名字和各音的度数，半音数由度数算出 */
export const SCALES = {
  major:["大调","R 2 3 4 5 6 7"], minor:["自然小调","R 2 ♭3 4 5 ♭6 ♭7"], harmonic:["和声小调","R 2 ♭3 4 5 ♭6 7"], melodic:["旋律小调","R 2 ♭3 4 5 6 7"],
  majorPenta:["大调五声","R 2 3 5 6"], minorPenta:["小调五声","R ♭3 4 5 ♭7"], majorBlues:["大调布鲁斯","R 2 ♭3 3 5 6"], minorBlues:["小调布鲁斯","R ♭3 4 ♭5 5 ♭7"],
  dorian:["多利亚","R 2 ♭3 4 5 6 ♭7"], phrygian:["弗里几亚","R ♭2 ♭3 4 5 ♭6 ♭7"], lydian:["利底亚","R 2 3 ♯4 5 6 7"], mixolydian:["混合利底亚","R 2 3 4 5 6 ♭7"], locrian:["洛克里亚","R ♭2 ♭3 4 ♭5 ♭6 ♭7"],
  altered:["变化音阶","R ♭9 ♯9 3 ♭5 ♯5 ♭7"], lydianDominant:["利底亚属","R 2 3 ♯4 5 6 ♭7"], phrygianDominant:["弗里几亚属","R ♭2 3 4 5 ♭6 ♭7"],
  halfWhole:["半全减音阶","R ♭9 ♯9 3 ♯11 5 13 ♭7"], wholeHalf:["全半减音阶","R 2 ♭3 4 ♭5 ♭6 6 7"], wholeTone:["全音阶","R 2 3 ♯4 ♯5 ♭7"],
};
const GROUPS = [["常用",["major","minor","harmonic","melodic"]], ["五声和布鲁斯",["majorPenta","minorPenta","majorBlues","minorBlues"]],
  ["调式",["dorian","phrygian","lydian","mixolydian","locrian"]], ["属和弦与对称",["altered","lydianDominant","phrygianDominant","halfWhole","wholeHalf","wholeTone"]]];
const STEP = { R:0, 2:2, 3:4, 4:5, 5:7, 6:9, 7:11, 9:2, 11:5, 13:9 };
const stepOf = label => STEP[label.replace(/[♭♯]/,"")] + (label[0] === "♭" ? -1 : label[0] === "♯" ? 1 : 0);
/** 跟随和弦又没指定音阶时，按和弦性质选最常用的一种 */
function scaleFor({ tones }) {
  const has = t => tones.includes(t);
  if (has(3) && !has(4)) return has(6) && !has(7) ? has(10) ? "locrian" : "wholeHalf" : "dorian";
  if (has(10)) return has(8) && !has(7) ? has(1) ? "altered" : "wholeTone" : "mixolydian";
  return "major";
}

/** 音阶是底图，scale 为 auto 时按调性（跟随和弦时按和弦性质）选。开启叠层后所有音程相对当前和弦，避免出现两个根音。 */
export function fretLayers(key, name, overlay, { scale:wanted = "auto", follow = false } = {}) {
  const match = /^([A-G][#♯b♭]?)\s*(m|min|minor|-|小调|maj|major|大调)?$/i.exec(key?.trim() ?? "");
  const home = match && match[1][0].toUpperCase() + match[1].slice(1), current = parseChord(name ?? "");
  const byChord = follow && current, tonic = byChord ? /^[A-G][#♯b♭]?/.exec(name.trim())[0] : home;
  const id = SCALES[wanted] ? wanted : byChord ? scaleFor(current) : /^(m|min|minor|-|小调)$/i.test(match?.[2]) ? "minor" : "major";
  const scale = new Map(tonic ? SCALES[id][1].split(" ").map(label => [(pitchOf(tonic) + stepOf(label)) % 12, label]) : []);
  const chord = (overlay || !tonic) && current;
  const tones = chord && chordTones(chord);
  const spell = s => s?.replace("#","♯").replace(/(?<=.)b/,"♭");
  return {
    title:tonic ? spell(tonic) + " " + SCALES[id][0] : "调性未知",
    home:spell(home), root:spell(tonic), id,
    fallback:!tonic,
    dot(midi) {
      const pc = midi % 12, inScale = scale.has(pc), bright = chord && tones.has(pc);
      if (!inScale && !bright) return null;
      return { label:chord ? interval(midi, chord) : scale.get(pc), dim:!!chord && !bright };
    },
  };
}

const CHOICE = "komo.fretboard.v1";
let choice;
/** 两种谱共用同一个选择，下次打开还在 */
function chosen() {
  if (!choice) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(CHOICE)); } catch { /* 用默认 */ }
    choice = { scale:SCALES[saved?.scale] ? saved.scale : "auto", follow:saved?.follow === true };
  }
  return choice;
}

const place = fretAt;
/** 手画的琴身。抖动用固定的种子，每次画出来都一样 */
function drawNeck(svg, W, H, frets) {
  const fretAt = f => place(f, frets);
  let seed = 41;
  const rand = () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; }, shake = n => (rand() * 2 - 1) * n;
  const r = n => n.toFixed(1);
  /** 从一点到另一点，中间手抖几下 */
  const stroke = (x1, y1, x2, y2, wobble, move = true) => {
    const long = Math.hypot(x2 - x1, y2 - y1), steps = Math.max(2, Math.round(long / 70)), out = [move ? "M" + r(x1) + " " + r(y1) : "L" + r(x1) + " " + r(y1)];
    for (let i = 1; i <= steps; i++) {
      const at = i / steps, mid = (i - .5) / steps, end = i === steps ? 0 : wobble * .5;
      out.push("Q" + r(x1 + (x2 - x1) * mid + shake(wobble)) + " " + r(y1 + (y2 - y1) * mid + shake(wobble)) + " " + r(x1 + (x2 - x1) * at + shake(end)) + " " + r(y1 + (y2 - y1) * at + shake(end)));
    }
    return out.join("");
  };
  const path = (cls, d, width) => `<path class="${cls}" d="${d}"${width ? ` stroke-width="${r(width)}"` : ""}/>`;
  const edge = Math.max(8, H * .085), top = x => stringAt(1, x / W) * H - edge, low = x => stringAt(6, x / W) * H + edge, nut = NUT * W, tail = W + 7;
  const outline = (x1, x2, w) => stroke(x1, top(x1), x2, top(x2), w) + stroke(x2, top(x2), x2 + shake(2), low(x2), w, false) + stroke(x2, low(x2), x1, low(x1), w, false) + "Z";
  const parts = [`<defs><clipPath id="fbClip"><path d="${outline(nut, tail, .5)}"/></clipPath></defs>`];
  parts.push(path("fb-head", outline(-6, nut, .8)), path("fb-wood", outline(nut, tail, .8)));
  // 木纹：长而淡的波浪线
  let grain = "";
  for (let i = 0; i < 26; i++) { const x = nut + rand() * W * .8, y = -edge + rand() * (H + 2 * edge), long = W * (.12 + rand() * .35); grain += stroke(x, y, x + long, y + shake(4), 2.2); }
  // 下沿的排线阴影，把板子托出厚度
  let hatch = "";
  for (let x = nut + 4; x < tail; x += 5 + rand() * 3) hatch += "M" + r(x) + " " + r(low(x) - 1) + "l" + r(4 + shake(1.5)) + " " + r(-edge * (.55 + rand() * .3));
  parts.push(`<g clip-path="url(#fbClip)">${path("fb-grain", grain)}${path("fb-hatch", hatch)}</g>`);
  // 贝壳点：描两圈，线头不完全对上
  const size = Math.max(3.4, H * .036);
  for (const f of INLAYS.filter(f => f <= frets)) for (const s of f === 12 ? [2.5, 4.5] : [3.5]) {
    const x = (fretAt(f - 1) + fretAt(f)) / 2, cx = x * W, cy = stringAt(s, x) * H, ring = k => { let d = ""; for (let i = 0; i <= 9; i++) { const a = i / 9 * 6.6 + k, q = size + shake(.5); d += (i ? "L" : "M") + r(cx + Math.cos(a) * q) + " " + r(cy + Math.sin(a) * q); } return d; };
    parts.push(path("fb-pearl", ring(.4) + "Z"), path("fb-pearl-line", ring(2)));
  }
  // 品丝：一道亮的金属，右边贴一道铅笔影子
  for (let f = 1; f <= frets; f++) {
    const x = fretAt(f) * W, lean = shake(.7), line = (dx, w) => stroke(x + dx, top(x) + 1, x + dx + lean, low(x) - 1, w);
    parts.push(path("fb-shade", line(1.7, .4), 1.2), path("fb-wire", line(0, .35), 2.6), path("fb-shine", line(-.6, .3), .8));
  }
  parts.push(path("fb-nut", stroke(nut - 5, top(nut) - 1, nut, top(nut) - 1, .3) + stroke(nut, top(nut) - 1, nut, low(nut) + 1, .5, false) + stroke(nut, low(nut) + 1, nut - 5, low(nut) + 1, .3, false) + "Z"));
  // 弦：越低越粗，低音三根是缠弦，叠一层细碎的短线
  for (let s = 1; s <= 6; s++) {
    const d = stroke(-6, stringAt(s, 0) * H, tail, stringAt(s, 1) * H, .55), w = .9 + (s - 1) * .32;
    parts.push(path("fb-under", d, w + .9), path("fb-string", d, w));
    if (s > 3) parts.push(path("fb-wound", d, w));
  }
  parts.push(path("fb-outline", outline(nut, tail, 1)), path("fb-outline faint", outline(nut + 1, tail - 1, 1.6)));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = parts.join("");
}

/** pick(string, fret)：点了指板上的一格，不给就只看。tuning 是 1 到 6 弦空弦的音高，变调夹算在里面 */
export function createFretboard(host, el, pick, { frets = FRETS, tuning = TUNING } = {}) {
  const fretAt = f => place(f, frets);
  host.classList.add("fretboard");
  const dots = new Map(), pct = n => n * 100 + "%";
  let drawn, width;
  const put = (cls, text, x, y) => { const node = el("span", cls, text); if (x != null) node.style.left = x; if (y != null) node.style.top = y; host.append(node); return node; };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "fb-neck");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  host.append(svg);
  // 手指按在品丝前面一点，不在两品正中
  const press = f => f ? `calc(${pct(fretAt(f))} - var(--dot) * .5 - 3px)` : pct(NUT * .42);
  tuning.map(noteName).forEach((name, i) => put("fb-name", name, null, pct(stringAt(i + 1, 0))));
  for (let f = 0; f <= frets; f++) put("fb-number" + (INLAYS.includes(f) ? " inlay" : ""), String(f), press(f));
  for (let string = 1; string <= 6; string++) for (let f = 0; f <= frets; f++) dots.set(string + "/" + f, put("fb-dot", "", press(f), pct(stringAt(string, f ? fretAt(f) : 0))));
  let redraw;
  const watch = new ResizeObserver(() => {
    const W = host.clientWidth, H = host.clientHeight;
    // 侧栏滑动、拖分隔线时宽度每帧都在变：先拉伸，停下来再重画木纹和品丝
    clearTimeout(redraw);
    if (!W || !H || width === W) return;
    const draw = () => { width = W; drawNeck(svg, W, H, frets); };
    if (width) redraw = setTimeout(draw, 90); else draw();
  });
  watch.observe(host);
  host.setAttribute("role", "img");
  host.onpointerdown = pick && (e => {
    if (e.button) return;
    e.preventDefault();
    const box = host.getBoundingClientRect(), x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height;
    const pinch = PINCH * (1 - x), string = Math.round((y - pinch) / (1 - 2 * pinch) * 5) + 1;
    if (x >= -.01 && x <= 1.01 && string >= 1 && string <= 6) pick(string, fretFrom(x, frets));
  });
  function set(node, label, cls) {
    const name = "fb-dot on" + cls + (label.length > 2 ? " long" : "");
    if (node.textContent !== label) node.textContent = label;
    if (node.className !== name) node.className = name;
  }
  const tools = el("div", "fb-tools"), pickers = el("div", "fb-scale"), rootPick = el("select"), scalePick = el("select"), toggle = el("button", null, "和弦音");
  toggle.type = "button";
  toggle.title = "突出当前和弦音，音程改为相对和弦根音";
  const keyRoot = new Option("", "key"), chordRoot = new Option("", "chord"), auto = new Option("", "auto");
  rootPick.append(keyRoot, chordRoot);
  rootPick.setAttribute("aria-label", "音阶主音");
  scalePick.append(auto, ...GROUPS.map(([label, ids]) => { const group = el("optgroup"); group.label = label; group.append(...ids.map(id => new Option(SCALES[id][0], id))); return group; }));
  scalePick.setAttribute("aria-label", "音阶");
  rootPick.onchange = scalePick.onchange = () => {
    choice = { scale:scalePick.value, follow:rootPick.value === "chord" };
    try { localStorage.setItem(CHOICE, JSON.stringify(choice)); } catch { /* 存不下就只在这次有效 */ }
    if (last) show(...last);
  };
  pickers.append(rootPick, scalePick);
  tools.append(pickers, toggle);
  host.before(tools);
  let overlay = false, last;
  toggle.onclick = () => { overlay = !overlay; if (last) show(...last); };
  function show(name, focus, notes = [], key = "") {
    last = [name, focus, notes, key];
    const positions = list => new Set(list.map(n => n.string + "/" + n.fret));
    const now = positions(notes), play = positions(focus ?? []);
    const options = chosen(), state = [key, overlay, options.scale, options.follow, name, [...play].sort(), [...now].sort()].join("|");
    if (state === drawn) return;
    drawn = state;
    const layer = fretLayers(key, name, overlay, options);
    const label = (option, text) => { if (option.text !== text) option.text = text; };
    label(keyRoot, layer.home ?? "调性未知");
    label(chordRoot, options.follow && parseChord(name ?? "") ? layer.root + " · 跟随和弦" : "跟随和弦");
    label(auto, options.scale === "auto" && !layer.fallback ? SCALES[layer.id][0] + " · 自动" : "自动");
    rootPick.value = options.follow ? "chord" : "key";
    scalePick.value = options.scale;
    scalePick.disabled = layer.fallback;
    toggle.disabled = layer.fallback;
    toggle.setAttribute("aria-pressed", String(overlay || layer.fallback));
    toggle.title = name ? "突出 " + name + " 和弦音" : "突出和弦音";
    for (const [key, node] of dots) {
      const [s, f] = key.split("/").map(Number), midi = tuning[s-1] + f;
      const dot = layer.dot(midi), ring = now.has(key) ? " sounding" : "";
      if (dot) set(node, dot.label, (dot.label === "R" ? " root" : "") + (dot.dim && !ring ? " far" : "") + ring);
      else if (play.has(key) || ring) set(node, noteName(midi), " passing" + ring);
      else node.classList.remove("on", "sounding");
    }
    host.setAttribute("aria-label", layer.title + (overlay || layer.fallback ? "，" + name + " 和弦音" : ""));
  }
  return {
    show,
    remove() { clearTimeout(redraw); watch.disconnect(); tools.remove(); host.replaceChildren(); },
  };
}
