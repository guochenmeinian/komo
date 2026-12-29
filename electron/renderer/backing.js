// 和弦谱的伴奏、吉他谱和播放条。谱面由 reader.js 打开，这里管声音、TAB 和每首歌自己的设置。
import { arrange, chordTab, levels, strike, STYLES, styleOf } from "./band.js";
import { chordTones, degree, noteName, parseChord, pitchOf, TUNING } from "./chords.js";
import { beatsOf, moveKey, moveName, route, usesFlats } from "./chord-sheet.js";
import { drawChart, pretty } from "./chart-view.js";
import { createFretboard } from "./fretboard.js";
import { bendText, rhythm, TECHNIQUES } from "./rhythm.js";
import { createSoloBrief, sections } from "./solo-brief.js";
import { createSynth, readBank } from "./synth.js";
import { TabView } from "./tab.js";
import { createTone, toneOf, TONES } from "./tones.js";

// 吉他谱里的和弦和伴奏的和弦是同一个声部，写好的 solo 单独一个
const PARTS = ["drums", "bass", "comp", "solo"];
const KEYS = ["C","Db","D","Eb","E","F","Gb","G","Ab","A","Bb","B"];
const KEYED = { b:"bend", r:"release", v:"vibrato", h:"legato", s:"slide", x:"dead", ".":"dot" };
const round = n => Math.round(n * 1000) / 1000;

/** "x46454"（6 弦到 1 弦），两位数品用空格或 - 隔开："x 10 12 12 11 10" */
export function readFrets(text) {
  const list = /[\s-]/.test(text.trim()) ? text.trim().split(/[\s-]+/) : [...text.trim()];
  if (list.length !== 6 || !list.every(f => /^(x|\d{1,2})$/i.test(f))) throw Error("和弦指法要写 6 根弦，从 6 弦到 1 弦，例如 x46454");
  return list.reverse().map(f => /x/i.test(f) ? null : Number(f));
}
export const writeFrets = notes => { const f = Array(6).fill("x"); for (const n of notes) f[6 - n.string] = String(n.fret); return f.join(f.some(x => x.length > 1) ? " " : ""); };

/** 校对要写进一小节的音，按不出来的直接报错，由写的人改 */
export function checkBar(bar, beats, raw) {
  const notes = raw.map(n => ({ beat:round(n.beat - 1), string:n.string, fret:n.fret, ...(n.length ? { length:n.length } : {}), ...(n.bend ? { bend:n.bend } : {}), ...(n.tech?.length ? { tech:[...new Set(n.tech)] } : {}) })).sort((a, b) => a.beat - b.beat || a.string - b.string);
  const groups = new Map();
  for (const n of notes) {
    if (!(n.beat >= 0 && n.beat < beats)) throw Error(`第 ${bar} 小节没有第 ${n.beat + 1} 拍，这小节共 ${beats} 拍`);
    if (!Number.isInteger(n.string) || n.string < 1 || n.string > 6 || !Number.isInteger(n.fret) || n.fret < 0 || n.fret > 22) throw Error(`第 ${bar} 小节按不出 ${n.string} 弦 ${n.fret} 品`);
    const same = groups.get(n.beat) ?? [];
    if (same.some(o => o.string === n.string)) throw Error(`第 ${bar} 小节第 ${n.beat + 1} 拍，${n.string} 弦上有两个音`);
    groups.set(n.beat, [...same, n]);
    const where = `第 ${bar} 小节第 ${n.beat + 1} 拍 ${n.string} 弦`, next = notes.find(o => o.string === n.string && o.beat > n.beat);
    if (n.bend !== undefined && ![1,2,3,4].includes(n.bend)) throw Error(where + "：bend 是推几个半音，只能是 1、2、3、4");
    if (n.bend && !n.fret) throw Error(where + "：空弦推不了");
    for (const t of n.tech ?? []) if (!TECHNIQUES[t]) throw Error(where + "：没有 " + t + " 这种技巧");
    if (n.tech?.includes("release") && !n.bend) throw Error(where + "：release 要和 bend 一起写");
    if (n.tech?.some(t => t === "slide" || t === "legato") && next?.fret === n.fret) throw Error(where + "：slide 和 legato 要连到同一根弦上不同的品，下一个音还是 " + n.fret + " 品");
  }
  for (const [beat, same] of groups) {
    const pressed = same.map(n => n.fret).filter(Boolean), span = Math.max(...pressed) - Math.min(...pressed);
    if (pressed.length > 1 && span > 4) throw Error(`第 ${bar} 小节第 ${beat + 1} 拍跨了 ${span + 1} 品，一只手按不到`);
  }
  return notes;
}
/** 每个音是和弦的几度，写完拿来核对 */
export function explain(notes, play) {
  let inside = 0, sum = 0;
  const text = notes.map(n => {
    const midi = TUNING[n.string-1] + n.fret, chord = parseChord(play.findLast(c => c.beat <= n.beat + .01)?.name ?? "");
    sum++;
    // 推弦按推到的音算
    if (chord && chordTones(chord).has((midi + (n.bend ?? 0)) % 12)) inside++;
    const name = m => noteName(m) + (chord ? "=" + degree(m, chord) : "");
    return round(n.beat + 1) + ":" + name(midi) + (n.bend ? "→" + name(midi + n.bend) : "");
  }).join(" ");
  return { degrees:text, inChord:inside + "/" + sum };
}

export function createBacking({ $, el, ask, changed, send }) {
  const bar = $("band"), sheetBox = $("paper"), tabBox = $("chartTab");
  let chart, item, store, view, context, synth, bank, run, frame, timer, guitar, prepared, loading;
  // 编辑光标：{ bar, beat, string }，beat 是小节里的第几拍，从 0 起
  let caret = null, digits = "", digitTimer;
  const tools = $("noteTools");
  const tab = new TabView($("chartNotes"), {
    pick:(b, extend) => pick(b, extend), pickRange:r => select(r.from, r.to),
    note:id => { const c = { bar:Math.floor(id / 1e6) + 1, beat:Math.floor(id % 1e6 / 10) / 1000, string:id % 10 }; const n = shown(c.bar).find(n => n.string === c.string && Math.abs(n.beat - c.beat) < .01); point({ ...c, beat:n?.beat ?? c.beat }); },
    place(beat, string) {
      const bar = Math.min(chart.blocks.length, Math.floor(beat / main() + 1e-6) + 1), b = chart.blocks[bar-1], at = (beat - (bar - 1) * main()) * b.beats / main(), grid = step(bar);
      const near = shown(bar).map(n => n.beat).sort((a, c) => Math.abs(a - at) - Math.abs(c - at))[0];
      const snapped = Math.min(Math.round(at / grid), Math.ceil(b.beats / grid) - 1) * grid;
      point({ bar, beat:near !== undefined && Math.abs(near - at) <= Math.abs(snapped - at) ? near : snapped, string });
      if (run) start(bar);
    },
    drawn:() => mark(),
  });
  const neck = createFretboard($("chartNeck"), el, onNeck);

  const save = () => { try { localStorage.setItem("komo.chart.v1." + item.path, JSON.stringify(store)); } catch { /* 存不下时这次照常用 */ } };
  const main = () => chart.blocks[0].beats;
  const names = b => b.play.map(c => ({ beat:c.beat, name:c.name === "N.C." ? c.name : moveName(c.name, store.key, flats()) }));
  const flats = () => usesFlats(moveKey(chart.key || "C", store.key));

  /** 写好的谱记着当时的调；换调后整条平移，按不到就高八度 */
  function written(layer) {
    const bars = store[layer] ?? {}, list = Object.entries(bars), shift = b => ((store.key - b.key + 6) % 12 + 12) % 12 - 6;
    const up = list.some(([, b]) => b.notes.some(n => n.fret + shift(b) < 0)) ? 12 : 0;
    return new Map(list.map(([n, b]) => [Number(n), b.notes.map(x => ({ ...x, fret:x.fret + shift(b) + up }))]));
  }
  /** 每小节吉他要弹的音，谱面和声音共用 */
  function arrangeGuitar() {
    const own = written("chords"), state = { at:3 }, solo = written("solo");
    const auto = chart.blocks.map((b, i) => {
      if (!own.has(i + 1)) return chordTab(store.style, names(b), b.beats, b.compound, state);
      const top = own.get(i + 1).map(n => n.fret).filter(Boolean);
      if (top.length) state.at = Math.min(...top);
      return own.get(i + 1);
    });
    prepared = { own, solo, auto };
    $("bandMix").lastElementChild.hidden = $("soloTone").hidden = !solo.size;
  }

  function drawTab() {
    if (tabBox.hidden) return;
    const n = main(), solo = store.layer === "solo", spb = 60 / store.bpm;
    const notes = chart.blocks.flatMap((b, i) => (solo ? prepared.solo.get(i + 1) ?? [] : prepared.auto[i]).map(x => ({ ...(x.bend ? { bend:x.bend } : {}), ...(x.tech ? { tech:x.tech } : {}), long:(x.length ?? 1) * n / b.beats, id:i * 1e6 + Math.round(x.beat * 1000) * 10 + x.string, beat:i * n + x.beat * n / b.beats, string:x.string, midi:TUNING[x.string-1] + x.fret, sure:1 })));
    // 滑音和击勾弦连到同一根弦的下一个音，最远到下一小节
    for (const x of notes) if (x.tech?.some(t => t === "slide" || t === "legato")) {
      const next = notes.filter(o => o.string === x.string && o.beat > x.beat + .01 && o.beat < (Math.floor(x.beat / n + 1e-6) + 2) * n - .01).sort((a, b) => a.beat - b.beat)[0];
      if (next && next.midi !== x.midi) x.to = { beat:next.beat, up:next.midi > x.midi };
    }
    const beatsOn = new Map(chart.blocks.map((b, i) => [i + 1, rhythm(solo ? prepared.solo.get(i + 1) ?? [] : prepared.auto[i], b.beats, b.compound).map(m => n === b.beats ? m : { ...m, scale:n / b.beats })]).filter(([, m]) => m.length));
    guitar = { rhythm:beatsOn, bpm:store.bpm, beats:Array.from({ length:chart.blocks.length * n + 1 }, (_, i) => i * spb), beatsPerBar:n, firstBeat:0, key:"", capo:0, tuning:TUNING, notes,
      chords:chart.blocks.flatMap((b, i) => b.again ? [] : names(b).map((c, k, all) => {
        // 只换低音时只写低音，三个和弦挤在一小节里也看得清
        const only = k && all[k-1].name.split("/")[0] === c.name.split("/")[0] && c.name.includes("/");
        return { beat:i * n + c.beat * n / b.beats, name:c.name === "N.C." ? c.name : only ? pretty(c.name).slice(pretty(c.name).indexOf("/")) : pretty(c.name) };
      })) };
    tab.draw(guitar);
    tab.range(item.bar ? { from:item.bar, to:item.to || item.bar } : null);
    show();
    $("tabUndo").disabled = !store.undo.length;
    $("tabClear").disabled = !Object.keys(store[store.layer] ?? {}).length;
  }

  // ---- 手改谱 ----
  const step = bar => chart.blocks[bar-1].compound ? 1/3 : .5;
  const shown = bar => (store.layer === "solo" ? prepared.solo.get(bar) : prepared.auto[bar-1]) ?? [];
  const under = () => caret && shown(caret.bar).find(n => n.string === caret.string && Math.abs(n.beat - caret.beat) < .02);
  /** 把光标、选中的音和旁边的按钮画到现在的位置 */
  function mark() {
    const note = under(), n = main();
    tab.select(null);
    tools.hidden = true;
    const box = caret && tab.mark((caret.bar - 1) * n + caret.beat * n / chart.blocks[caret.bar-1].beats, caret.string);
    if (!box) return void tab.mark(null);
    if (!note) return;
    const length = lengthOf(note);
    for (const b of tools.querySelectorAll("button")) if (b.dataset.length) b.setAttribute("aria-pressed", String(Math.abs(Number(b.dataset.length) * (dotted(length) ? 1.5 : 1) - length) < .03));
      else if (b.value === "dot") b.setAttribute("aria-pressed", String(dotted(length)));
      else if (b.value === "bend") { b.setAttribute("aria-pressed", String(!!note.bend)); b.lastElementChild.textContent = note.bend ? bendText(note.bend) : ""; }
      else if (TECHNIQUES[b.value]) b.setAttribute("aria-pressed", String(!!note.tech?.includes(b.value)));
    const id = (caret.bar - 1) * 1e6 + Math.round(note.beat * 1000) * 10 + note.string;
    tab.select(id, tab.root.querySelector(`[data-note="${id}"]`));
    const at = box.getBoundingClientRect(), root = tab.root.getBoundingClientRect();
    tab.root.append(tools);
    tools.hidden = false;
    tools.style.top = at.bottom - root.top + tab.root.scrollTop + 7 + "px";
    tools.style.left = Math.max(6, Math.min(at.left + at.width / 2 - root.left - tools.offsetWidth / 2, tab.root.clientWidth - tools.offsetWidth - 6)) + "px";
  }
  function point(next) {
    caret = next;
    digits = "";
    mark();
    if (!run) { show(); scope(); }
  }
  /** 整层换算到现在的调再改，免得别的小节移调时把手改的音也带跑 */
  const rebased = layer => Object.fromEntries([...written(layer)].map(([n, notes]) => [n, { ...store[layer][n], key:store.key, notes }]));
  /** 换掉光标所在小节的音。同一拍跨几品由人自己决定，只拦按不出来的 */
  function edit(notes, next = caret) {
    if (notes.some(n => n.fret < 0 || n.fret > 22 || n.string < 1 || n.string > 6)) return;
    remember();
    const { bar } = caret, layer = store.layer;
    store[layer] = rebased(layer);
    if (notes.length) store[layer][bar] = { key:store.key, hand:true, notes:notes.map(n => ({ ...n, beat:round(n.beat) })).sort((a, b) => a.beat - b.beat || a.string - b.string) };
    else delete store[layer][bar];
    caret = next;
    refresh();
  }
  function put(string, fret) {
    const old = under(), same = n => Math.abs(n.beat - caret.beat) < .02;
    // 和弦层点别的弦是加一个音，solo 层是把这个音挪过去
    const rest = shown(caret.bar).filter(n => n !== old || (store.layer === "chords" && string !== old.string)).filter(n => !(same(n) && n.string === string));
    const { bend, tech, length } = old ?? {}, kept = old && old.string === string ? { bend, tech } : {};
    if (!fret) delete kept.bend;
    edit([...rest, tidy({ beat:caret.beat, string, fret, length:length ?? (store.layer === "solo" ? step(caret.bar) : undefined), ...kept })], { ...caret, string });
    void pluck(under());
  }
  function onNeck(string, fret) {
    if (caret) { put(string, fret); tab.root.focus({ preventScroll:true }); }
    else void pluck({ string, fret });
  }
  /** 去掉空字段；没有推弦就没有放回 */
  function tidy({ bend, tech, length, ...note }) {
    const list = (tech ?? []).filter(t => t !== "release" || bend);
    return { ...note, ...(length ? { length } : {}), ...(bend ? { bend } : {}), ...(list.length ? { tech:list } : {}) };
  }
  const lengthOf = note => { const b = chart.blocks[caret.bar-1], next = Math.min(b.beats, ...shown(caret.bar).map(n => n.beat).filter(x => x > note.beat + .02)); return Math.min(note.length ?? next - note.beat, next - note.beat); };
  const dotted = length => [.375, .75, 1.5, 3].some(x => Math.abs(x - length) < .03);
  /** 时值和技巧：按一下加上，再按一下去掉；推弦依次是全音、半音、一个半、两个全音、不推 */
  function shape(note, what, length) {
    let { bend, tech = [], length:long = lengthOf(note) } = note;
    if (length) long = dotted(long) && length < 4 ? length * 1.5 : length;
    else if (what === "dot") long = dotted(long) ? long / 1.5 : long * 1.5;
    else if (what === "bend") { if (!note.fret) return; bend = { undefined:2, 2:1, 1:3, 3:4 }[bend]; }
    else tech = tech.includes(what) ? tech.filter(t => t !== what) : [...tech.filter(t => !(["slide","legato"].includes(t) && ["slide","legato"].includes(what))), what];
    if (what === "release" && !bend) bend = 2;
    const next = tidy({ ...note, bend, tech, length:long });
    edit(shown(caret.bar).map(n => n === note ? next : n));
    void pluck(under());
  }
  function change(what) {
    const note = under();
    if (!note) return;
    if (what === "bend" || what === "dot" || TECHNIQUES[what]) return shape(note, what);
    const others = shown(caret.bar).filter(n => n !== note);
    if (what === "remove") return edit(others);
    if (what === "lower" || what === "higher") { const fret = note.fret + (what === "lower" ? -1 : 1); if (fret >= 0 && fret <= 22) put(note.string, fret); return; }
    const beat = note.beat + (what === "earlier" ? -1 : 1) * step(caret.bar);
    if (beat < -.01 || beat >= chart.blocks[caret.bar-1].beats - .01 || others.some(n => n.string === note.string && Math.abs(n.beat - beat) < .02)) return;
    edit([...others, { ...note, beat:Math.max(0, beat) }], { ...caret, beat:round(Math.max(0, beat)) });
  }
  /** 光标左右走：停在格子上，也停在每个音上 */
  function walk(way, fine) {
    const grid = fine ? .25 : step(caret.bar), b = chart.blocks[caret.bar-1], line = way < 0 ? Math.ceil(caret.beat / grid - .01) - 1 : Math.floor(caret.beat / grid + .01) + 1;
    const stops = [line * grid, ...shown(caret.bar).map(n => n.beat).filter(x => way < 0 ? x < caret.beat - .02 : x > caret.beat + .02)];
    const beat = way < 0 ? Math.max(...stops) : Math.min(...stops);
    if (beat >= 0 && beat < b.beats - .01) return point({ ...caret, beat });
    const bar = caret.bar + way, other = chart.blocks[bar-1];
    if (other) point({ ...caret, bar, beat:way < 0 ? Math.max(other.beats - step(bar), ...shown(bar).map(n => n.beat)) : 0 });
  }
  function onKey(e) {
    if (!caret) return false;
    if (/^\d$/.test(e.key)) {
      digits = (digits + e.key).slice(-2);
      if (Number(digits) > 22) digits = e.key;
      const kept = digits;
      put(caret.string, Number(digits));
      digits = kept;
      clearTimeout(digitTimer);
      digitTimer = setTimeout(() => { digits = ""; }, 900);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") { if (e.altKey) change(e.key === "ArrowLeft" ? "earlier" : "later"); else walk(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") point({ ...caret, string:Math.max(1, Math.min(6, caret.string + (e.key === "ArrowUp" ? -1 : 1))) });
    else if (e.key === "-") change("lower");
    else if (e.key === "+" || e.key === "=") change("higher");
    else if (e.key === "Backspace" || e.key === "Delete") change("remove");
    else if (KEYED[e.key]) change(KEYED[e.key]);
    else return false;
    return true;
  }
  tools.onpointerdown = e => e.preventDefault();
  for (const b of tools.querySelectorAll("button")) b.onclick = e => {
    e.stopPropagation();
    const note = under();
    if (b.dataset.length) { if (note) shape(note, "length", Number(b.dataset.length)); } else change(b.value);
  };
  /** 改音时响一下，正在播放就不插嘴 */
  async function pluck(note) {
    if (run || !note) return;
    try { await ready(); } catch { return; }
    if (run) return;
    if (sample?.tone !== store.tone) {
      sample?.chain.close();
      const out = context.createGain();
      out.gain.value = .6;
      out.connect(context.destination);
      sample = { tone:store.tone, chain:createTone(context, out, store.tone, store.bpm) };
    }
    const [e] = strike([{ ...note, beat:0, length:2 }], 4, "solo", "pop");
    synth(sample.chain.input, soundOf(sample.chain, e), { ...e, at:context.currentTime + .01, long:Math.min(e.long, note.bend || note.tech ? .9 : .6) }, false);
    clearTimeout(quiet);
    quiet = setTimeout(() => { if (!run) void context.suspend(); }, 1600);
  }
  let quiet, sample;
  // 闷音换成闷音吉他的采样，萨克斯这类音色就只缩短
  const soundOf = (chain, e) => e.muted && chain.program >= 24 && chain.program <= 31 ? 28 : chain.program;

  function mode() {
    const guitarView = store.view === "tab";
    for (const b of $("chartViews").children) b.setAttribute("aria-pressed", String((b.value === "tab") === guitarView));
    for (const b of $("tabLayers").children) b.setAttribute("aria-pressed", String(b.value === store.layer));
    sheetBox.hidden = guitarView;
    tabBox.hidden = !guitarView;
  }
  function controls() {
    $("bandStyle").value = store.style;
    $("bandBpm").value = store.bpm;
    $("soloTone").value = store.tone;
    $("bandKey").replaceChildren(...KEYS.map((_, i) => { const n = (i - pitchOf(chart.key || "C") + 12) % 12, o = new Option(moveKey(chart.key || "C", n).replace("#","♯").replace("b","♭") + (n ? "" : " 原调"), String(n)); return o; }));
    $("bandKey").value = String(store.key);
    for (const b of $("bandMix").children) b.setAttribute("aria-pressed", String(!store.mute.includes(b.value)));
    scope();
  }
  function scope() {
    const loop = item.to > item.bar;
    $("bandLoop").hidden = !loop;
    if (loop) $("bandLoop").firstChild.textContent = item.bar + "–" + item.to + " ";
    const first = item.bar || (store.view === "tab" && caret?.bar);
    if (!run) $("bandWhere").textContent = first && !loop ? "从第 " + first + " 小节起" : chart.blocks.length + " 小节";
  }
  /** 重画和弦谱。sheet 由 reader 建好 */
  function draw(sheet) {
    arrangeGuitar();
    view = drawChart(el, sheet, chart, chart.title || item.name, store.key, { pick, range:select, start });
    view.range(item.bar, item.to || item.bar);
    mode();
    drawTab();
  }
  function select(from, to) {
    item.bar = from || null;
    item.to = to > from ? to : null;
    view.range(item.bar, item.to || item.bar);
    tab.range(item.bar ? { from:item.bar, to:item.to || item.bar } : null);
    if (!run) show();
    else if (item.to || run.loop) start(item.bar || run.bar || 1);
    scope();
    changed();
  }
  function pick(n, extend) {
    if (extend && item.bar) return select(Math.min(item.bar, n), Math.max(item.to || item.bar, n));
    if (item.bar === n && !item.to) return select(null);
    const playing = run;
    select(n);
    if (playing && run === playing) start(n);
  }

  // ---- 播放 ----
  async function ready() {
    context ??= new AudioContext({ latencyHint:"playback" });
    loading ??= fetch("/band.sf2").then(r => { if (!r.ok) throw Error("音色库读取失败"); return r.arrayBuffer(); }).then(d => { bank = readBank(d); synth = createSynth(context, bank); });
    try { await Promise.all([loading, context.resume()]); } catch (error) { loading = undefined; throw error; }
  }
  const level = p => store.mute.includes(p) ? 0 : levels(store.style)[p === "solo" ? "guitar" : p];
  const balance = () => { for (const p of PARTS) run.buses[p].gain.setTargetAtTime(level(p), context.currentTime, .02); };
  function room(ctx, out) {
    const size = ctx.sampleRate * 1.1, echo = ctx.createBuffer(2, size, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = echo.getChannelData(c); for (let i = 0; i < size; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / size) ** 3.2; }
    const verb = ctx.createConvolver(), wet = ctx.createGain();
    verb.buffer = echo; wet.gain.value = .16;
    verb.connect(wet).connect(out);
    return verb;
  }
  const start = from => play(from ?? item.bar ?? (store.view === "tab" ? caret?.bar : undefined)).catch(error => { $("bandWhere").textContent = error.message || "播放不了伴奏"; });
  async function play(from) {
    const request = {}, version = chart;
    stop(true);
    run = request;
    try { await ready(); } catch (error) { if (run === request) stop(); throw error; }
    if (run !== request || version !== chart) return;
    const loop = item.to > item.bar, ctx = context, out = ctx.createDynamicsCompressor(), master = ctx.createGain(), buses = {};
    master.gain.value = .95;
    out.connect(master).connect(ctx.destination);
    const verb = room(ctx, out);
    for (const p of PARTS) { const g = buses[p] = ctx.createGain(); g.gain.value = level(p); g.connect(out); if (p !== "bass") g.connect(verb); }
    const tone = createTone(ctx, buses.solo, store.tone, store.bpm);
    const all = loop ? Array.from({ length:item.to - item.bar + 1 }, (_, i) => item.bar - 1 + i) : route(chart.blocks);
    // 前奏只弹一遍
    const intro = chart.blocks[0].section === "In" ? Math.max(0, chart.blocks.findIndex(b => b.section && b.section !== "In")) : 0;
    let index = Math.max(0, all.indexOf((from ?? item.bar ?? 1) - 1));
    if (from && !all.includes(from - 1)) { all.splice(0, all.length, ...chart.blocks.keys()); index = from - 1; }
    Object.assign(run, { loop, master, buses, tone, all, intro, index, pass:0, at:ctx.currentTime + .12, shown:[], state:{ bass:36, keys:[60] }, chokes:new Map(), count:store.count !== false });
    $("bandPlay").classList.add("on");
    $("bandPlay").setAttribute("aria-label", "停止");
    schedule();
    timer = setInterval(schedule, 40);
    follow();
  }
  function schedule() {
    const r = run, ctx = context;
    if (!r?.master) return;
    const ahead = document.hidden ? 2.6 : .28;
    while (r.at < ctx.currentTime + ahead) {
      const spb = 60 / store.bpm, i = r.all[r.index], b = chart.blocks[i];
      if (r.at < ctx.currentTime) r.at = ctx.currentTime + .05;
      if (r.count) {
        r.count = false;
        for (let k = 0; k < b.beats; k++) synth(r.buses.drums, 0, { at:r.at + k * spb, long:.1, midi:37, vel:k ? .6 : .85 }, true);
        r.shown.push({ at:r.at, spb, count:b.beats });
        r.at += b.beats * spb;
        continue;
      }
      const following = r.all[r.index + 1] ?? (r.loop ? r.all[0] : r.all.find(x => x >= r.intro)), next = chart.blocks[following];
      const style = store.style === "waltz" && b.beats !== 3 ? "swing" : store.style;
      const events = arrange({ style, beats:b.beats, compound:b.compound, play:names(b), next:next && names(next)[0].name, seed:i * 131 + r.pass * 977 + 7,
        fill:!!next?.section && following !== i, first:!!b.section && (r.pass > 0 || r.index > 0) }, r.state);
      const own = prepared.own.get(i + 1), chords = store.view === "tab" && store.layer === "chords" || own;
      const heard = chords ? events.filter(e => e.part !== "comp") : events;
      if (chords) heard.push(...strike(prepared.auto[i], b.beats, "comp", style).map(e => ({ ...e, vel:e.vel * .92, guitar:true })));
      const solo = prepared.solo.get(i + 1);
      if (solo) heard.push(...strike(solo, b.beats, "solo", style, { before:prepared.solo.get(r.all[r.index - 1] + 1), after:prepared.solo.get(following + 1) }));
      const { bass, comp } = STYLES[style], gt = ["bossa"].includes(style) ? 24 : ["swing","waltz"].includes(style) ? 26 : ["folk","ballad"].includes(style) ? 25 : 27;
      for (const e of heard) {
        const at = r.at + e.at * spb + (e.delay ?? 0), solos = e.part === "solo", voices = synth(solos ? r.tone.input : r.buses[e.part], solos ? soundOf(r.tone, e) : e.part === "drums" ? 0 : e.part === "bass" ? bass : e.part === "comp" && !e.guitar ? comp : gt, { ...e, at, long:e.long * spb }, e.part === "drums");
        // 闭镲会掐掉还在响的开镲
        if (e.part === "drums") for (const v of voices) if (v.choke) { for (const old of r.chokes.get(v.choke) ?? []) old.gain.gain.setTargetAtTime(0, at, .012); r.chokes.set(v.choke, [v]); }
      }
      r.shown.push({ at:r.at, spb, bar:i + 1, beats:b.beats });
      r.at += b.beats * spb;
      if (++r.index >= r.all.length) { r.index = r.loop ? 0 : Math.max(0, r.all.findIndex(x => x >= r.intro)); r.pass++; }
    }
  }
  function follow() {
    if (!run) return;
    const time = context.currentTime - (context.outputLatency || 0), list = run.shown;
    while (list.length > 1 && list[1].at <= time) list.shift();
    const now = list[0];
    if (now && now.at <= time) {
      const beat = Math.min((time - now.at) / now.spb, (now.beats ?? now.count) - .001);
      if (now.count) $("bandWhere").textContent = "预备 " + (Math.floor(beat) + 1);
      else {
        $("bandWhere").textContent = "第 " + now.bar + " 小节 · " + (Math.floor(beat) + 1);
        const fresh = run.bar !== now.bar;
        run.bar = now.bar;
        show({ bar:now.bar, beat }, fresh);
      }
    }
    frame = requestAnimationFrame(follow);
  }
  function show(at = run ? { bar:run.bar || item.bar || 1, beat:0 } : caret ?? { bar:item.bar || 1, beat:0 }, fresh = false) {
    if (run) {
      const node = view.cursor(at.bar, at.beat);
      if (fresh && !sheetBox.hidden) node?.scrollIntoView({ block:"nearest", behavior:"smooth" });
    }
    if (tabBox.hidden || !guitar) return;
    const b = chart.blocks[at.bar-1], n = main(), beat = (at.bar - 1) * n + at.beat * n / b.beats, time = beat * 60 / store.bpm;
    tab.cursor(time, !!run, beat);
    const list = names(b), k = list.findLastIndex(c => c.beat <= at.beat + .02), next = list[k+1] ?? (chart.blocks[at.bar] && names(chart.blocks[at.bar])[0]);
    const name = list[Math.max(0, k)].name;
    const from = list[Math.max(0, k)].beat, until = list[k+1]?.beat ?? b.beats, notes = shown(at.bar);
    const onsets = notes.map(x => x.beat).filter(x => store.layer === "solo" || x >= from - .02 && x < until - .02).sort((a, c) => a - c);
    const onset = onsets.findLast(x => x <= at.beat + .02) ?? (store.layer === "chords" ? onsets[0] : undefined);
    // 和弦的按法一直圈着，换按法才动；solo 跟着响的音走
    neck.show(name, notes.filter(x => x.beat === onset && (store.layer === "chords" || at.beat < onset + (x.length ?? 1))));
    $("chartNow").textContent = pretty(name);
    $("chartNext").textContent = next ? "下一个 " + pretty(next.name) : "";
  }
  function stop(restart = false) {
    clearInterval(timer);
    cancelAnimationFrame(frame);
    const old = run;
    run = undefined;
    if (old?.master) {
      old.master.gain.setTargetAtTime(0, context.currentTime, .012);
      setTimeout(() => { old.master.disconnect(); old.tone.close(); }, 90);
    }
    if (restart) return;
    $("bandPlay").classList.remove("on");
    $("bandPlay").setAttribute("aria-label", "播放伴奏");
    view?.cursor(0);
    if (chart) scope();
    if (context) setTimeout(() => { if (!run) void context.suspend(); }, 400);
  }
  const toggle = () => run ? stop() : void start();

  // ---- 改设置 ----
  function refresh() { arrangeGuitar(); drawTab(); save(); }
  /** 换调要重画谱面；换风格只影响吉他和声音 */
  function set({ style, bpm, key, tone }) {
    if (tone && TONES[tone] && tone !== store.tone) {
      store.tone = tone;
      if (run?.tone) { const old = run.tone; run.tone = createTone(context, run.buses.solo, tone, store.bpm); setTimeout(() => old.close(), 900); }
    }
    if (style && STYLES[style] && style !== store.style) { store.style = style; if (run?.buses) balance(); }
    if (Number.isFinite(bpm)) store.bpm = Math.min(300, Math.max(30, Math.round(bpm)));
    const moved = Number.isInteger(key) && key !== store.key;
    if (moved) store.key = key;
    save();
    controls();
    if (moved) changed("paint"); else refresh();
  }
  $("bandPlay").onclick = toggle;
  $("bandStyle").replaceChildren(...Object.entries(STYLES).map(([k, s]) => new Option(s.name, k)));
  $("soloTone").replaceChildren(...Object.entries(TONES).map(([k, t]) => new Option(t.name, k)));
  $("soloTone").onchange = e => { set({ tone:e.target.value }); void pluck({ string:2, fret:8, tech:["vibrato"] }); };
  $("bandStyle").onchange = e => set({ style:e.target.value });
  $("bandKey").onchange = e => set({ key:Number(e.target.value) });
  $("bandBpm").onchange = e => set({ bpm:e.target.valueAsNumber || store.bpm });
  $("bandSlower").onclick = () => set({ bpm:store.bpm - 5 });
  $("bandFaster").onclick = () => set({ bpm:store.bpm + 5 });
  $("bandLoop").onclick = () => select(null);
  for (const b of $("bandMix").children) b.onclick = () => {
    store.mute = store.mute.includes(b.value) ? store.mute.filter(p => p !== b.value) : [...store.mute, b.value];
    if (run?.buses) balance();
    save(); controls();
  };
  for (const b of $("chartViews").children) b.onclick = () => { store.view = b.value; save(); mode(); drawTab(); };
  for (const b of $("tabLayers").children) b.onclick = () => { store.layer = b.value; save(); mode(); drawTab(); };
  $("tabUndo").onclick = () => undo();
  $("tabClear").onclick = () => { remember(); store[store.layer] = {}; refresh(); };
  createSoloBrief({ $, el,
    open:() => item.bar ? { from:item.bar, to:item.to || item.bar } : null,
    send(text) {
      store.layer = "solo";
      point(null);
      save(); mode(); drawTab();
      send(text);
    } });
  function remember() { store.undo = [...store.undo, JSON.stringify([store.solo, store.chords])].slice(-40); }
  function undo() {
    if (!store.undo.length) throw Error("没有可撤销的改动");
    [store.solo, store.chords] = JSON.parse(store.undo.pop());
    refresh();
  }

  /** 对话写谱：整批校对通过才落笔 */
  function write({ layer, bars = [], clear, undo:back }) {
    if (back) { undo(); return { undone:true }; }
    if (!["solo", "chords"].includes(layer)) throw Error("layer 只能是 solo 或 chords");
    if (!bars.length && !clear) throw Error("没有要写的小节");
    const next = rebased(layer), report = [];
    if (clear) for (const n of Object.keys(next)) if (Number(n) >= (clear.from ?? 1) && Number(n) <= (clear.to ?? Infinity)) delete next[n];
    for (const { bar:n, notes = [], grips = [] } of bars) {
      const b = chart.blocks[n-1];
      if (!b) throw Error("没有第 " + n + " 小节，共 " + chart.blocks.length + " 小节");
      const raw = [...notes, ...grips.flatMap(g => readFrets(g.frets).flatMap((fret, i) => fret === null ? [] : [{ beat:g.beat, string:i + 1, fret }]))];
      const checked = checkBar(n, b.beats, raw);
      if (checked.length) next[n] = { key:store.key, notes:checked }; else delete next[n];
      report.push({ bar:n, chords:names(b).map(c => round(c.beat + 1) + ":" + c.name).join(" "), ...explain(checked, names(b)) });
    }
    remember();
    caret = null;
    store[layer] = next;
    store.layer = layer;
    store.view = "tab";
    save(); mode(); refresh();
    if (bars.length) { const list = bars.map(b => b.bar); if (!run) tab.cursor((Math.min(...list) - 1) * main() * 60 / store.bpm, true); }
    return { written:layer, bars:report.length ? report : undefined, playing:!!run };
  }
  /** 对话读谱：和弦按现在的调，带上已经写好的吉他谱 */
  function describe(n) {
    const b = chart.blocks[n-1], text = names(b).map(c => round(c.beat + 1) + ":" + c.name).join(" ");
    const solo = prepared.solo.get(n), own = prepared.own.get(n), list = prepared.auto[n-1], grips = [...new Set(list.map(x => x.beat))].map(beat => round(beat + 1) + ":" + writeFrets(list.filter(x => x.beat === beat)));
    const hand = [["solo",solo],["chords",own]].filter(([l, w]) => w && store[l][n].hand).map(([l]) => l);
    return { bar:n, ...(b.mark ? { mark:b.mark } : {}), beats:b.beats, chords:text, repeat:[b.left === "repeat" && "start", b.right === "repeat" && "end"].filter(Boolean).join("+") || undefined,
      ...(solo ? { solo:solo.map(x => round(x.beat + 1) + ":" + x.string + "/" + x.fret + (x.length || x.bend || x.tech ? "(" + [x.length && round(x.length), x.bend && "bend" + x.bend, ...(x.tech ?? [])].filter(Boolean).join(",") + ")" : "")).join(" ") } : {}), [own ? "writtenGrips" : "autoGrips"]:grips.join(" "), ...(hand.length ? { editedByUser:hand } : {}) };
  }
  const about = () => ({ title:chart.title, composer:chart.composer || undefined, key:moveKey(chart.key || "C", store.key), writtenKey:chart.key, style:STYLES[store.style].name, bpm:store.bpm, sections:sections(chart.blocks).map(s => s.name + " " + s.from + "–" + s.to).join("，") });
  function text(from, to) {
    const a = about(), lines = [];
    for (let n = from; n <= to; n++) {
      const d = describe(n), b = chart.blocks[n-1];
      lines.push([n, d.mark && "[" + d.mark + "]", b.left === "repeat" && "𝄆", d.chords, b.right === "repeat" && "𝄇", to - from < 16 && d.solo && "solo " + d.solo].filter(Boolean).join(" "));
    }
    return `${[a.title, "调 " + a.key, a.style, a.bpm + " BPM"].filter(Boolean).join(" · ")}\n小节 [标记] 拍:和弦\n` + lines.join("\n");
  }
  function prepare({ from, to, bpm, style, key, tone }) {
    if (from !== undefined || to !== undefined) {
      const a = from ?? 1, b = to ?? Math.min(a + 7, chart.blocks.length);
      if (a > b || b > chart.blocks.length) throw Error("请指定 1–" + chart.blocks.length + " 之间的小节");
      select(a, b);
    }
    let n;
    if (key !== undefined) {
      if (!/^[A-G][#b♯♭]?m?$/.test(key)) throw Error("调号写成 C、F#、Bb 这样");
      n = (pitchOf(key) - pitchOf(chart.key || "C") + 12) % 12;
    }
    if (style !== undefined && !STYLES[style]) throw Error("风格可选 " + Object.keys(STYLES).join("、"));
    if (tone !== undefined && !TONES[tone]) throw Error("音色可选 " + Object.keys(TONES).join("、"));
    set({ style, bpm, key:n, tone });
    return { ...about(), soloTone:store.tone, loop:item.to ? { from:item.bar, to:item.to } : "whole song", playing:!!run, note:run ? undefined : "已设好，等用户按播放" };
  }

  document.addEventListener("visibilitychange", () => { if (run) schedule(); });
  window.addEventListener("pagehide", () => stop());
  $("reader").addEventListener("keydown", e => {
    if (!chart || e.target.closest("input, select, [popover]")) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "z" && !e.shiftKey && !tabBox.hidden) { e.preventDefault(); if (store.undo.length) undo(); return; }
    if (e.metaKey || e.ctrlKey) return;
    if (!tabBox.hidden && tabBox.contains(e.target) && onKey(e)) { e.preventDefault(); return; }
    if (e.altKey) return;
    if (e.key === " ") { e.preventDefault(); toggle(); }
    else if (e.key === "Escape" && caret && !tabBox.hidden) { e.stopPropagation(); point(null); }
    else if (e.key === "Escape" && item.bar) { e.stopPropagation(); select(null); }
  });
  return {
    open(next, tabItem) {
      chart = next; item = tabItem; caret = null;
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem("komo.chart.v1." + item.path)) ?? {}; } catch { /* 用默认 */ }
      const style = STYLES[saved.style] ? saved.style : styleOf(chart.style, main());
      store = { key:0, bpm:chart.tempo >= 30 && chart.tempo <= 300 ? Math.round(chart.tempo) : STYLES[style].bpm, mute:[], view:"chart", layer:"chords", solo:{}, chords:{}, undo:[], ...saved, style, tone:toneOf(saved.tone) };
      if (item.bar && !chart.blocks[item.bar-1]) item.bar = item.to = null;
      if (item.to && !chart.blocks[item.to-1]) item.to = null;
      bar.hidden = $("chartViews").hidden = false;
      controls();
    },
    close() {
      stop();
      chart = item = view = guitar = undefined;
      caret = null; tools.hidden = true; $("soloBrief").hidePopover();
      tab.clear();
      bar.hidden = $("chartViews").hidden = tabBox.hidden = true;
      sheetBox.hidden = false;
    },
    draw, select, write, describe, text, prepare, about,
  };
}
