import { pitchOf } from "./chords.js";

// Read harmony directly: a chord chart may have no notes, strings or TAB at all.
const suffix = new Map(Object.entries({
  major:"", minor:"m", dominant:"7", augmented:"+", diminished:"dim",
  "major-seventh":"maj7", "minor-seventh":"m7", "diminished-seventh":"dim7",
  "half-diminished":"m7♭5", "augmented-seventh":"+7", "major-minor":"m(maj7)",
  "major-sixth":"6", "minor-sixth":"m6", "dominant-ninth":"9", "minor-ninth":"m9",
  "major-ninth":"maj9", "dominant-11th":"11", "major-11th":"maj11", "minor-11th":"m11",
  "dominant-13th":"13", "major-13th":"maj13", "minor-13th":"m13",
  "suspended-second":"sus2", "suspended-fourth":"sus4", power:"5",
}));
const text = (node, selector) => node.querySelector(selector)?.textContent.trim() || "";
const accidental = n => ({"1":"♯","-1":"♭","2":"𝄪","-2":"𝄫"})[n] || "";
const pitch = (node, tag) => text(node,tag+"-step") + accidental(text(node,tag+"-alter"));
function name(h) {
  const kind = text(h,"kind");
  if (kind === "none") return "N.C.";
  const root = pitch(h,"root"), bass = pitch(h,"bass");
  const quality = h.querySelector("kind")?.getAttribute("text") || (suffix.get(kind) ?? kind);
  const degrees = [...h.querySelectorAll("degree")].map(d => {
    const type = text(d,"degree-type");
    return (type === "subtract" ? "no" : type === "add" ? "add" : "") +
      accidental(text(d,"degree-alter")) + text(d,"degree-value");
  });
  return (root || text(h,"function") || "?") + quality + degrees.join("") + (bass ? "/" + bass : "");
}

/** iReal 和 MusicXML 的写法统一成 C#m7、Emaj7、Bm7b5 这一种，谱面、伴奏和对话都读它 */
export function plainName(name) {
  const m = /^([A-G][#b♯♭]?)([^/]*)(\/.+)?$/.exec(name);
  if (!m) return name;
  const q = m[2].replace(/^-/,"m").replace(/\^(?=7|9|11|13)/,"maj").replace(/\^/,"maj7").replace(/^h7?/,"m7b5").replace(/^o/,"dim");
  return (m[1] + q + (m[3] || "")).replaceAll("♯","#").replaceAll("♭","b");
}
const SHARP = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], FLAT = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","Bb","B"];
/** 调号写降号还是升号。小调看关系大调 */
export const usesFlats = key => { const p = (pitchOf(key) + (/[-m]$/.test(key) ? 3 : 0)) % 12; return [1,3,5,8,10].includes(p); };
export const moveName = (name, n, flats) => n % 12 === 0 ? name : name.replace(/^[A-G][#b]?|(?<=\/)[A-G][#b]?/g, r => (flats ? FLAT : SHARP)[(pitchOf(r) + n % 12 + 12) % 12]);
export const moveKey = (key, n) => { const p = (pitchOf(key) + n % 12 + 12) % 12, minor = /[-m]$/.test(key) ? "m" : ""; return (usesFlats(FLAT[p] + minor) ? FLAT : SHARP)[p] + minor; };

const NUMERALS = ["I","♭II","II","♭III","III","IV","♯IV","V","♭VI","VI","♭VII","VII"];
/** 和弦在调里是几级，tonic 是主音的音高：Bbm6 在 F 大调是 IVm，C/E 在 C 大调是 I/III。
 * 只写级数和大小减增，六、七、九音和弦名上已经有了，再写一遍反而像另一个和弦 */
export function degreeName(name, tonic) {
  const m = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(name);
  if (!m) return "";
  const at = p => NUMERALS[((pitchOf(p) - tonic) % 12 + 12) % 12];
  return at(m[1]) + (/^(m7b5|ø)/.test(m[2]) ? "ø" : /^(dim|°|o)/.test(m[2]) ? "°" : /^(aug|\+)/.test(m[2]) ? "+" : /^(m(?!aj)|-)/.test(m[2]) ? "m" : "") + (m[3] ? "/" + at(m[3]) : "");
}

const SIGNS = { segno:"𝄋", coda:"𝄌", fermata:"𝄐" };
const compound = ([n, d]) => d === 8 && n % 3 === 0 && n > 3;
/** 一小节几拍：四分音符算一拍，6/8、12/8 按大拍 */
export const beatsOf = meter => compound(meter) ? meter[0] / 3 : meter[0] * 4 / meter[1];

/** 补齐每小节的拍数、实际要弹的和弦，以及给对话看的文字 */
export function finish(chart) {
  let meter = [4,4], held = "N.C.";
  chart.blocks.forEach((b, i, all) => {
    if (b.meter) meter = b.meter;
    b.beats = beatsOf(meter);
    b.compound = compound(meter);
    const back = b.again || (all[i-1]?.again === 2 && !b.cells.length ? 2 : 0);
    if (back && all[i-back]) b.play = all[i-back].play.filter(c => c.beat < b.beats);
    else {
      b.play = b.cells.filter(c => c.name).map(({ beat, name }) => ({ beat, name }));
      if (!b.play.length || b.play[0].beat > 0) b.play.unshift({ beat:0, name:held });
    }
    held = b.play.at(-1).name;
    b.mark = [b.section, b.meter?.join("/"), b.ending && b.ending + ".", b.segno && SIGNS.segno, b.coda && SIGNS.coda, b.fermata && SIGNS.fermata, ...b.texts].filter(Boolean).join(" · ");
    const at = n => Math.round(n * 100) / 100 + 1;
    const alt = c => c.alt ? " (" + c.alt + ")" : "";
    const inside = b.again ? (b.again === 2 ? "𝄏" : "𝄎") : b.cells.filter(c => c.name || c.alt).map(c => (c.name || "") + alt(c)).join("  ") || "—";
    b.symbols = [b.left === "repeat" && "𝄆", inside, b.right === "repeat" && "𝄇"].filter(Boolean).join(" ");
    const timed = b.play.length > 1 ? b.play.map(c => at(c.beat) + ":" + c.name).join(" ") : b.play[0].name;
    b.tab = [b.mark && "[" + b.mark + "]", b.left === "repeat" && "𝄆", timed, b.cells.filter(c => c.alt).map(alt).join("").trim(), b.right === "repeat" && "𝄇"].filter(Boolean).join(" ");
  });
  return chart;
}
const fresh = () => ({ cells:[], span:0, pad:0, gap:0, texts:[], left:"single", right:"single", again:0 });

const madeStyle = doc => { try { return JSON.parse(text(doc,'miscellaneous-field[name="komo-chart"]')).style || ""; } catch { return ""; } };

export function chordSheet(data, includeTab = false) {
  const raw = new TextDecoder().decode(data);
  if (!raw.includes("harmony") && !includeTab) return;
  if (/<!ENTITY/i.test(raw)) throw Error("不支持自定义 XML 实体");
  const doc = new DOMParser().parseFromString(raw, "application/xml");
  if (doc.querySelector("parsererror")) throw Error("无法解析 MusicXML");
  if (doc.documentElement.localName !== "score-partwise" || (!includeTab && doc.querySelector("staff-tuning, technical string"))) return;
  const part = [...doc.querySelectorAll("part")].find(p => p.querySelector("harmony"))
    ?? (includeTab && doc.querySelector('miscellaneous-field[name="komo-chart"]') ? doc.querySelector("part") : null);
  if (!part) return;
  let divisions = 1, meter = [4,4], column = 0;
  const blocks = [...part.querySelectorAll("measure")].map(m => {
    const b = fresh();
    b.span = 4;
    const time = m.querySelector("time");
    if (time) {
      const next = [Number(text(time,"beats")), Number(text(time,"beat-type"))];
      if (next[0] > 0 && next[0] < 33 && [2,4,8,16].includes(next[1])) b.meter = meter = next;
    }
    const unit = compound(meter) ? 1.5 : 1, beats = beatsOf(meter);
    let at = 0;
    for (const n of m.children) {
      const long = Number(text(n,"duration")) || 0;
      if (n.localName === "attributes") divisions = Number(text(n,"divisions")) || divisions;
      else if (n.localName === "note" && !n.querySelector("chord, grace")) at += long;
      else if (n.localName === "forward") at += long;
      else if (n.localName === "backup") at -= long;
      else if (n.localName === "harmony") b.cells.push({ beat:Math.max(0, (at + (Number(text(n,"offset")) || 0)) / divisions / unit), name:plainName(name(n)) });
      else if (n.localName === "direction") {
        for (const w of n.querySelectorAll("words")) if (w.textContent.trim()) b.texts.push(w.textContent.trim().slice(0, 40));
        if (n.querySelector("segno")) b.segno = true;
        if (n.querySelector("coda")) b.coda = at > 0 ? "after" : "before";
      }
    }
    // 没有音符时值的谱，和弦都落在同一点：平均分开
    if (b.cells.length > 1 && new Set(b.cells.map(c => c.beat)).size < b.cells.length || b.cells.some(c => c.beat >= beats)) b.cells.forEach((c, i, all) => { c.beat = Math.floor(i * beats / all.length); });
    b.cells.forEach(c => { c.slot = Math.min(3, Math.floor(c.beat * 4 / beats)); });
    b.section = text(m,"rehearsal") || undefined;
    if (m.querySelector('repeat[direction="forward"]')) b.left = "repeat";
    const end = m.querySelector('repeat[direction="backward"]'), style = text(m,'barline[location="right"] bar-style');
    b.right = end ? "repeat" : style === "light-heavy" ? "final" : style === "light-light" ? "double" : "single";
    if (Number(end?.getAttribute("times")) > 2) b.times = Number(end.getAttribute("times"));
    b.ending = parseInt(m.querySelector('ending[type="start"]')?.getAttribute("number")) || undefined;
    if (m.querySelector("measure-repeat")) b.again = 1;
    if (b.section && column % 4) b.pad = (4 - column % 4) * 4;
    column = b.section ? 1 : column + 1;
    return b;
  });
  const fifths = text(part,"key fifths"), minor = text(part,"key mode") === "minor";
  const key = fifths && ["C","G","D","A","E","B","F#","C#","Ab","Eb","Bb","F"][(Number(fifths) + (minor ? 3 : 0) + 24) % 12] + (minor ? "m" : "");
  if (blocks.length) return finish({ title:text(doc,"work-title") || text(doc,"movement-title"), composer:text(doc,'creator[type="composer"]'), style:madeStyle(doc),
    key:key || "C", tempo:Number(part.querySelector("sound[tempo]")?.getAttribute("tempo")) || 0, blocks });
}

// The backing editor uses six strings, standard tuning and zero-based beats.
export function guitarChart(staff, title, harmony) {
  const score=staff.track.score;
  if (staff.capo || staff.tuning.join(",")!=="64,59,55,50,45,40" || !staff.bars.length) return;
  const written={}, blocks=[];
  let previous="", hasNotes=false;
  for (const bar of staff.bars) {
    const m=bar.masterBar, meter=[m.timeSignatureNumerator,m.timeSignatureDenominator];
    const beats=beatsOf(meter), unit=compound(meter)?1440:960;
    if (!Number.isInteger(beats) || beats<1 || beats>16) return;
    const b=fresh(), notes=[], seen=new Set();
    b.span=4;
    if (previous!==meter.join("/")) b.meter=meter;
    previous=meter.join("/");
    if (m.isRepeatStart) b.left="repeat";
    if (m.isRepeatEnd) { b.right="repeat"; b.times=m.repeatCount; }
    b.section=m.section?.text || m.section?.marker || undefined;
    for (const voice of bar.voices) for (const event of voice.beats) {
      const beat=event.playbackStart/unit;
      if (beat<0 || beat>=beats) { if(event.notes.length) return; continue; }
      const name=event.hasChord && event.chord?.name;
      if (name && !b.cells.some(c=>c.beat===beat)) b.cells.push({beat,slot:beat*4/beats,name:plainName(name)});
      for (const n of event.notes) {
        const string=7-n.string, fret=n.fret, key=string+"/"+beat;
        if (string<1 || string>6 || fret<0 || fret>22 || seen.has(key)) return;
        seen.add(key);
        notes.push({string,fret,beat,length:Math.min(event.playbackDuration/unit,beats-beat),
          ...(n.isDead && {tech:["dead"]})});
        hasNotes=true;
      }
    }
    b.cells.sort((a,b)=>a.beat-b.beat);
    blocks.push(b);
    written[blocks.length]={key:0,notes:notes.sort((a,b)=>a.beat-b.beat || a.string-b.string)};
  }
  if (!hasNotes) return;
  const key=["C","G","D","A","E","B","F#","C#","Ab","Eb","Bb","F"][((staff.bars[0].keySignature || 0)+12)%12];
  const source=harmony?.blocks.length===blocks.length && harmony.blocks.every((b,i)=>b.beats===beatsOf([staff.bars[i].masterBar.timeSignatureNumerator,staff.bars[i].masterBar.timeSignatureDenominator]))
    ? harmony : finish({key,blocks});
  return {...source,title:score.title || source.title || title,composer:score.artist || source.composer,
    tempo:source.tempo || score.tempo, written,track:staff.track.name};
}

// iReal Pro native chart notation. Keep written bar order; do not expand repeats.
// 一行 16 格，和弦占一格，空格是空着的格子，逗号只作分隔。所以格子的位置就是拍子的位置：
//   "C#-7 sW/G#,W/G,|" = C#-7 · 空 · /G# · /G = 第 1、3、4 拍
// Comments, rehearsal labels and alternative chords can themselves contain punctuation.
const TOKENS = /<[^>]*>|\*[^ ]|T\d\d|N\d+|\([^)]*\)|[A-G][#b]?(?:(?:maj|min|sus|alt|add|dim|aug)|[0-9#b+^oh-])*(?:\/[A-G][#b]?)?|W\/[A-G][#b]?|./gu;
export function libraryChart({ title, chart, composer = "", key = "C", style = "", tempo = 0 }) {
  const blocks = [];
  let b = fresh(), slots = [], opened = false, last = "", small = false;
  const place = (slot, count, beats) => count === beats || (count > beats && slots.every((s, i) => !s || i < beats)) ? slot : Math.floor(slot * beats / count * 2) / 2;
  let meter = [4,4];
  function close(right) {
    b.span = slots.length;
    b.right = right;
    if (b.meter) meter = b.meter;
    const beats = beatsOf(meter);
    b.cells = slots.flatMap((c, i) => c && (c.name || c.slash || c.alt) ? [{ ...c, slot:i, beat:place(i, slots.length, beats) }] : []);
    blocks.push(b);
    b = fresh();
    slots = [];
  }
  for (const token of chart.match(TOKENS) || []) {
    if ("|[]{}Z".includes(token)) {
      const line = { "|":"single", "[":"double", "{":"single", "]":"double", "}":"repeat", Z:"final" }[token];
      const blank = slots.every(s => !s) && !b.again;
      if (slots.length && blank && !opened) { b.pad += slots.length; slots = []; }
      else if (slots.length) close(line);
      else if ("]}Z".includes(token) && blocks.length) blocks.at(-1).right = line;
      if (token === "{") b.left = "repeat";
      if (token === "[") b.left = "double";
      opened = "|[{".includes(token);
    } else if (token.startsWith("<")) {
      const words = token.slice(1,-1).replace(/^\*\d{2}/,"").trim();
      if (words) b.texts.push(words);
    } else if (token.startsWith("*") && token[1]) b.section = token[1] === "i" ? "In" : token[1];
    else if (/^T\d\d$/.test(token)) b.meter = token === "T12" ? [12,8] : [Number(token[1]), Number(token[2])];
    else if (/^N\d/.test(token)) b.ending = Number(token.slice(1)) || undefined;
    else if (token === "S") b.segno = true;
    else if (token === "Q") b.coda = slots.some(Boolean) ? "after" : "before";
    else if (token === "f") b.fermata = true;
    else if (token === "U") b.texts.push("END");
    else if (token === "Y") b.gap++;
    else if (token === "s") small = true;
    else if (token === "l") small = false;
    else if (token === " ") slots.push(null);
    else if (token === "x" || token === "r") { b.again = token === "x" ? 1 : 2; slots.push({ sign:true }); }
    else if (token === "p") slots.push({ slash:true });
    else if (token === "n") slots.push({ name:"N.C." });
    else if (token.startsWith("(")) {
      const alt = token.slice(1,-1).trim().split(/\s+/).map(plainName).join(" "), at = slots.at(-1);
      if (!alt) continue;
      if (at) at.alt = alt; else if (slots.length) slots[slots.length-1] = { alt }; else slots.push({ alt });
    } else if (token.startsWith("W/")) slots.push({ name:last.replace(/\/.*/,"") + token.slice(1), bassOnly:true, small });
    else if (/^[A-G]/.test(token)) slots.push({ name:last = plainName(token), small });
  }
  if (slots.some(Boolean)) close("single");
  if (!blocks.length) throw Error("没有可读取的小节，请尝试导出 MusicXML。");
  const said = blocks.flatMap(x => x.texts).map(t => /bpm\D{0,3}(\d{2,3})|(\d{2,3})\s*bpm/i.exec(t)).find(Boolean);
  return finish({ title, composer, key:key.replace(/-$/,"m"), style, tempo:tempo || Number(said?.[1] || said?.[2]) || 0, blocks });
}

/** 实际演奏顺序：反复、跳房子、D.C./D.S.、Coda、Fine 都展开，返回小节下标 */
export function route(blocks) {
  const order = [], said = (b, r) => b.texts.some(t => r.test(t));
  const times = from => {
    let most = 2;
    for (let i = from; i < blocks.length; i++) {
      const b = blocks[i];
      if (i > from && b.left === "repeat") break;
      if (b.ending) most = Math.max(most, b.ending);
      for (const t of b.texts) { const n = /^(\d{1,2})\s*x\b/i.exec(t); if (n) most = Math.max(most, Math.min(16, Number(n[1]))); }
      if (b.times) most = Math.max(most, b.times);
      if (b.right === "repeat" && !blocks[i+1]?.ending) break;
    }
    return most;
  };
  const jumps = blocks.some(b => said(b, /D\.\s*[CS]\./i)), codas = blocks.flatMap((b, i) => b.coda ? [i] : []);
  let i = 0, start = 0, pass = 1, jump, jumped = false, final = false;
  while (i < blocks.length && order.length < 1500) {
    const b = blocks[i];
    if (b.left === "repeat" && start !== i) { start = i; pass = 1; }
    // 没有 D.C. 的 Coda 是最后一遍才用的结尾，循环练习时不进去
    if (!jumps && codas.length > 1 && i === codas[1]) break;
    if (b.ending) {
      let group = [i], k = i + 1;
      const wanted = final ? (typeof final === "number" ? final : Infinity) : pass;
      for (; k < blocks.length && blocks[k].left !== "repeat"; k++) if (blocks[k].ending) group.push(k);
      if (b.ending !== wanted) {
        const go = wanted === Infinity ? group.at(-1) : group.find(g => blocks[g].ending === wanted);
        if (go > i) { i = go; continue; }
      }
    }
    if (jumped === "coda" && b.coda === "before" && i === codas[0] && codas[1]) { i = codas[1]; jumped = "done"; continue; }
    order.push(i);
    if (jumped === "fine" && said(b, /\bfine\b/i) && !said(b, /D\.\s*[CS]\./i)) break;
    if (jumped === "coda" && b.coda && i === codas[0] && codas[1]) { i = codas[1]; jumped = "done"; final = false; start = i; pass = 1; continue; }
    if (b.right === "repeat" && !final) {
      if (pass < times(start)) { pass++; i = start; continue; }
      pass = 1; start = i + 1;
    }
    if (!jumped) {
      const words = b.texts.find(t => /D\.\s*[CS]\./i.test(t));
      if (words) jump = words;
      if (jump && (b.right !== "single" || i === blocks.length - 1)) {
        const nth = /(\d)(?:st|nd|rd|th)\s*end/i.exec(jump);
        jumped = /coda/i.test(jump) ? "coda" : /fine/i.test(jump) ? "fine" : "done";
        final = nth ? Number(nth[1]) : true;
        i = /D\.\s*S\./i.test(jump) ? Math.max(0, blocks.findIndex(x => x.segno)) : 0;
        start = i;
        continue;
      }
    }
    i++;
  }
  return order;
}

/** 谱上的段落：[{ name, from, to }]，开头没标记的算到第一个标记之前 */
export function sections(blocks) {
  const out = [];
  blocks.forEach((b, i) => {
    if (b.section || !out.length) out.push({ name:b.section === "In" ? "前奏" : b.section ? /^[A-Z]$/.test(b.section) ? b.section + " 段" : b.section : "开头", from:i + 1, to:i + 1 });
    else out.at(-1).to = i + 1;
  });
  return out;
}

/** "E major"、"C# minor" 这样的调名：主音，和显示用的写法 */
const keyParts = key => /^([A-G])([#b♯♭]?)\s*(m(?!aj)\w*)?/.exec(key ?? "");
export const chordHome = key => { const m = keyParts(key); return m ? pitchOf(m[1] + m[2]) : undefined; };
export const keyName = key => { const m = keyParts(key); return m ? m[1] + m[2].replace("#","♯").replace("b","♭") + (m[3] ? " 小调" : " 大调") : key ?? ""; };
