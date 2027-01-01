// 对话读 PDF、照片后交来的和弦，变成一份能打开、能伴奏的 MusicXML。级数换算和校对都在这里，不靠模型。
import { guitarStaff, tabMeasures } from "./tab-xml.js";
import { guitarChart, chordSheet, moveKey, moveName, plainName, usesFlats, beatsOf } from "./chord-sheet.js";
import { ascii, parseChord } from "./chords.js";

const STEPS = [0,2,4,5,7,9,11], FIFTHS = ["C","G","D","A","E","B","F#","C#"], FLATS = ["C","F","Bb","Eb","Ab","Db","Gb"];
const KINDS = { "":"major", m:"minor", 7:"dominant", maj7:"major-seventh", m7:"minor-seventh", 6:"major-sixth", m6:"minor-sixth", 9:"dominant-ninth", m9:"minor-ninth", maj9:"major-ninth", 11:"dominant-11th", m11:"minor-11th", 13:"dominant-13th",
  dim:"diminished", dim7:"diminished-seventh", m7b5:"half-diminished", "+":"augmented", sus2:"suspended-second", sus4:"suspended-fourth", sus:"suspended-fourth", 5:"power" };
const JUMP = /^(?:D\.?[CS]\.?(?:al)?(?:fine|coda)?|fine)$/i;
const FIELD = "komo-chart";
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" })[c]);
const clean = q => q.replace(/[()\s]/g,"").replace(/[△Δ]7?/,"maj7").replace(/^M(?=7|9|11|13)|^Maj/,"maj").replace(/^M$|^maj$/,"").replace(/^(-|min)(?!5)/,"m").replace(/^mM(?=7)/,"mmaj").replace(/-(?=5|9|13)/g,"b").replace(/\+(?=5|9|11)/g,"#").replace(/^[°o]/,"dim").replace(/^[øh]7?/,"m7b5").replace(/^aug/,"+");

/** 1、6m、5m7、4M7、17、5/7、4#m7-5 按调换算成和弦名。没写 m 就是大三和弦，不按顺阶改；字母和弦原样收下。
    /5 只换低音，和弦还是前一个（last） */
export function readChord(text, key, last) {
  const raw = ascii(text.trim());
  if (/^N\.?C\.?$/i.test(raw)) return "N.C.";
  const flats = usesFlats(key), home = /m$/.test(key) ? moveKey(key.slice(0, -1), 3) : key;
  const note = (sign, n) => moveName("C", (12 + STEPS[n-1] + (sign === "#" ? 1 : sign === "b" ? -1 : 0) + { C:0,D:2,E:4,F:5,G:7,A:9,B:11 }[home[0]] + (home[1] === "#" ? 1 : home[1] === "b" ? -1 : 0)) % 12, sign === "b" || flats);
  if (raw[0] === "/" && last && last !== "N.C.") return readChord(last.replace(/\/.*/, "") + "/" + (/[1-7]/.test(raw) ? readChord(raw.slice(1).replace(/^([1-7])([#b])$/, "$2$1"), key) : raw.slice(1)), key);
  const tidy = raw.replace(/^([1-7])([#b])(?!5|9|11|13)/, "$2$1").replace(/\/([1-7])([#b])$/, "/$2$1");
  const degree = /^([#b]?)([1-7])([^/]*)(?:\/([#b]?)([1-7])|\/([A-G][#b]?))?$/.exec(tidy), letter = /^([A-G][#b]?)([^/]*)(\/[A-G][#b]?)?$/.exec(raw);
  const name = degree ? note(degree[1], +degree[2]) + clean(degree[3]) + (degree[5] ? "/" + note(degree[4], +degree[5]) : degree[6] ? "/" + degree[6] : "") : letter ? plainName(letter[1] + clean(letter[2]) + (letter[3] || "")) : "";
  if (!name || !parseChord(name)) throw Error("看不懂和弦「" + text + "」。写成 6m、5m7、4M7 这样的级数，或 Dm、Cm7 这样的和弦名");
  return name;
}

/** 一小节："1"、"5m7 17"（平均分）、"1:3 2.5:6m"（拍:和弦）、"%"（同上一小节）、"-"（没标和弦，延续）。
    前后可带换拍号 T2/4，以及 |: :| [1 [2 segno coda fine D.C.alFine D.S.alCoda */
export function readBar(text, key, beats, n, last) {
  const fail = why => { throw Error("第 " + n + " 小节「" + text + "」：" + why); };
  const b = { chords:[], words:[] };
  for (const token of String(text).trim().split(/\s+/).filter(Boolean)) {
    if (/^T\d/.test(token)) { b.meter = meterOf(token.slice(1)); beats = beatsOf(b.meter); }
    else if (token === "|:") b.left = true;
    else if (token === ":|") b.right = true;
    else if (/^\[\d$/.test(token)) b.ending = Number(token[1]);
    else if (/^segno$/i.test(token)) b.segno = true;
    else if (/^coda$/i.test(token)) b.coda = b.chords.length || b.again || b.hold ? "after" : "before";
    else if (JUMP.test(token)) b.words.push(/^fine$/i.test(token) ? "Fine" : (/^D\.?C/i.test(token) ? "D.C." : "D.S.") + (/fine/i.test(token) ? " al Fine" : /coda/i.test(token) ? " al Coda" : ""));
    else if (token === "%") b.again = true;
    else if (token === "-") b.hold = true;
    else {
      const m = /^(\d+(?:\.\d+)?):(.+)$/.exec(token);
      try { b.chords.push({ ...(m ? { beat:Number(m[1]) - 1 } : {}), name:last = readChord(m ? m[2] : token, key, last) }); } catch (e) { fail(e.message); }
    }
  }
  if (!b.chords.length && !b.again && !b.hold) fail("没有和弦。没标和弦写 -，同上一小节写 %");
  if (b.chords.length && (b.again || b.hold)) fail("% 和 - 不能和和弦写在一起");
  if (b.chords.every(c => c.beat === undefined)) {
    if (b.chords.length > beats * 2) fail("和弦太多");
    b.chords.forEach((c, i, all) => { c.beat = all.length > beats ? i * beats / all.length : Math.floor(i * beats / all.length); });
  } else if (b.chords.some(c => c.beat === undefined)) fail("要么每个和弦都写拍子，要么都不写");
  if (b.chords.some((c, i, all) => c.beat < 0 || c.beat >= beats || i && c.beat <= all[i-1].beat)) fail("拍子要从小到大，在 1 到 " + beats + " 拍之内");
  return { ...b, beats, last };
}
function meterOf(text) {
  const m = /^(\d{1,2})\/(2|4|8)$/.exec(text || "")?.slice(1).map(Number);
  if (!m || m[0] < 1 || m[0] > 12) throw Error("拍号写成 4/4、3/4、6/8 这样");
  return m;
}

const pitch = (tag, name) => `<${tag}-step>${name[0]}</${tag}-step>` + (name[1] === "#" || name[1] === "b" ? `<${tag}-alter>${name[1] === "#" ? 1 : -1}</${tag}-alter>` : "");
function harmony(name) {
  if (name === "N.C.") return `<harmony><root><root-step text="">C</root-step></root><kind>none</kind></harmony>`;
  const [, root, quality, bass] = /^([A-G][#b]?)([^/]*)(?:\/(.+))?$/.exec(name);
  const kind = KINDS[quality] ?? (/^mmaj/.test(quality) ? "major-minor" : /^m/.test(quality) ? "minor-seventh" : /maj/.test(quality) ? "major-seventh" : /^dim/.test(quality) ? "diminished" : /7|9|11|13|alt/.test(quality) ? "dominant" : "major");
  return `<harmony><root>${pitch("root", root)}</root><kind text="${esc(quality)}">${kind}</kind>${bass ? `<bass>${pitch("bass", bass)}</bass>` : ""}</harmony>`;
}

/** source：{ title, composer, key, meter, bpm, style, sections:[{ name, bars:[…] }] }。整份校对通过才返回 */
export function chartXml(source) {
  const key = ascii(String(source.key || "").trim()).replace(/^1=/,"").replace(/\s*(minor|min)$/,"m").replace(/\s*(major|maj)$/,"");
  if (!/^[A-G][#b]?m?$/.test(key)) throw Error("调号写成 F、Bb、Dm 这样；谱上写 1=F 就是 F");
  const meter = meterOf(source.meter || "4/4"), time = m => `<time><beats>${m[0]}</beats><beat-type>${m[1]}</beat-type></time>`;
  const list = (source.sections || []).flatMap(s => (s.bars || []).map((text, i) => ({ text, section:i ? "" : String(s.name || "").trim().slice(0, 12) })));
  if (!list.length || list.length > 400) throw Error("要有 1–400 个小节");
  let now = meter, last;
  const bars = list.map((b, i) => {
    const bar = readBar(b.text, key, beatsOf(now), i + 1, last);
    now = bar.meter ?? now;
    last = bar.last;
    return { ...b, ...bar, unit:24 * (4 * now[0] / now[1]) / bar.beats };
  });
  const tab = source.tab === undefined ? null : tabMeasures(source.tab, bars);
  if (source.bpm && !Number.isFinite(source.bpm)) throw Error("速度应为数字");
  if (!tab && !bars.some(b => b.chords.length)) throw Error("没有读到和弦");
  if (bars[0].again) throw Error("第 1 小节前面没有可重复的小节");
  const minor = key.endsWith("m"), major = minor ? moveKey(key.slice(0, -1), 3) : key;
  const fifths = FIFTHS.includes(major) ? FIFTHS.indexOf(major) : -FLATS.indexOf(major);
  if (fifths > 7 || !FIFTHS.includes(major) && !FLATS.includes(major)) throw Error("不支持的调号 " + key);
  const direction = inner => `<direction placement="above"><direction-type>${inner}</direction-type></direction>`;
  const measures = bars.map((b, i) => {
    const out = [];
    if (b.left || b.ending) out.push(`<barline location="left">${b.ending ? `<ending number="${b.ending}" type="start"/>` : ""}${b.left ? '<repeat direction="forward"/>' : ""}</barline>`);
    if (!i) out.push(`<attributes><divisions>24</divisions><key><fifths>${fifths}</fifths><mode>${minor ? "minor" : "major"}</mode></key>${time(b.meter ?? meter)}${tab ? guitarStaff : ""}</attributes>`);
    else if (b.meter) out.push(`<attributes>${time(b.meter)}</attributes>`);
    if (b.again) out.push('<attributes><measure-style><measure-repeat type="start">1</measure-repeat></measure-style></attributes>');
    if (b.section) out.push(direction(`<rehearsal>${esc(b.section)}</rehearsal>`));
    if (!i && source.bpm) out.push(`<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${source.bpm}</per-minute></metronome></direction-type><sound tempo="${source.bpm}"/></direction>`);
    if (b.segno) out.push(direction("<segno/>"));
    if (b.coda === "before") out.push(direction("<coda/>"));
    if (tab) {
      for (const chord of b.chords) {
        const offset = Math.round(chord.beat * b.unit);
        out.push(harmony(chord.name).replace("</harmony>", `<offset>${offset}</offset></harmony>`));
      }
      out.push(tab[i]);
    } else {
      const starts = [...new Set([0, ...b.chords.map(c => c.beat)])];
      starts.forEach((at, k) => {
        const chord = b.chords.find(c => c.beat === at);
        if (chord) out.push(harmony(chord.name));
        out.push(`<note><rest/><duration>${Math.round((starts[k+1] ?? b.beats) * b.unit) - Math.round(at * b.unit)}</duration></note>`);
      });
    }
    if (b.coda === "after") out.push(direction("<coda/>"));
    for (const w of b.words) out.push(direction(`<words>${esc(w)}</words>`));
    const style = b.right || i === bars.length - 1 ? "light-heavy" : bars[i+1].section ? "light-light" : "";
    if (style) out.push(`<barline location="right"><bar-style>${style}</bar-style>${b.right ? '<repeat direction="backward"/>' : ""}</barline>`);
    return `<measure number="${i + 1}">${out.join("")}</measure>`;
  });
  const { title, composer, style, bpm, sections } = source;
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><work><work-title>${esc(title)}</work-title></work><identification>${composer ? `<creator type="composer">${esc(composer)}</creator>` : ""}<miscellaneous><miscellaneous-field name="${FIELD}">${esc(JSON.stringify({ title, composer, key, meter:meter.join("/"), bpm, style, sections, tab:source.tab }))}</miscellaneous-field></miscellaneous></identification><part-list><score-part id="P1"><part-name>${tab ? "Guitar" : "Chords"}</part-name></score-part></part-list><part id="P1">
${measures.join("\n")}
</part></score-partwise>
`;
}

/** Komo 做的谱里存着原样的输入，改几小节时从这里接着改 */
export function chartSource(data) {
  const text = /<miscellaneous-field name="komo-chart">([^<]*)</.exec(new TextDecoder().decode(data))?.[1];
  if (!text) return;
  try { return JSON.parse(text.replace(/&(lt|gt|quot|amp);/g, (_, c) => ({ lt:"<", gt:">", quot:'"', amp:"&" })[c])); } catch { return; }
}

/** 新谱直接用；fix 改几小节，append 把下一批页接在后面 */
export function revise(old, { fix, append, sections, ...change }) {
  const next = structuredClone({ ...old, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) });
  if (change.tab) {
    const count = old.sections.reduce((n,s)=>n+s.bars.length,0);
    if (!append || !old.tab || change.tab.some(n=>n.bar<=count)) throw Error("续写 TAB 只接受原 TAB 之后的新小节");
    next.tab = [...old.tab,...change.tab];
  }
  if (append) next.sections = [...old.sections, ...(sections || [])];
  else if (sections) next.sections = sections;
  for (const { bar, chords } of fix || []) {
    let n = bar - 1;
    const s = next.sections.find(s => n < s.bars.length || (n -= s.bars.length, false));
    if (!s) throw Error("没有第 " + bar + " 小节");
    s.bars[n] = chords;
  }
  return next;
}

/** 给模型核对用：每段一行，写的是播放时真正用的和弦 */
export async function readBack(xml) {
  const data = new TextEncoder().encode(xml), lines = [];
  const tab = chartSource(data)?.tab;
  let chart = chordSheet(data, !!tab);
  if (tab) {
    const api = await import("./alphaTab.mjs");
    const score = api.importer.ScoreLoader.loadScoreFromBytes(data);
    const staff = score.tracks[0]?.staves[0];
    const parsed = staff && guitarChart(staff, score.title, chart);
    if (!parsed || parsed.blocks !== chart?.blocks) throw Error("TAB 与和弦视图的小节或拍号不一致");
    const expected = chart.blocks.map(()=>[]);
    const key = (beat,n) => [beat.toFixed(6),n.string,n.fret,n.length.toFixed(6)].join("/");
    for (const n of tab) expected[n.bar-1].push(key(n.beat,n));
    expected.forEach((notes,i)=>{
      const actual = parsed.written[i+1].notes.map(n=>key(n.beat+1,n));
      if (actual.sort().join() !== notes.sort().join()) throw Error(`第 ${i+1} 小节 TAB 回读时弦品、拍位或时值发生变化，未保存`);
    });
    chart = parsed;
  }
  chart.blocks.forEach((b, i) => {
    if (b.section || !i) lines.push((b.section || "开头") + "（第 " + (i + 1) + " 小节起）");
    lines[lines.length-1] += (i && !b.section ? " | " : " ") + b.symbols + (b.cells.some(c => c.beat % 1) ? " @" + b.cells.map(c => Math.round(c.beat * 100) / 100 + 1).join(",") : "");
  });
  return { chart, ...(tab && {tabNotes:tab.length}), totalBars:chart.blocks.length, sections:lines, noChordPrinted:chart.blocks.flatMap((b, i) => b.cells.length || b.again ? [] : [i + 1]) };
}
