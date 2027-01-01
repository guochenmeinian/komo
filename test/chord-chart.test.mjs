import assert from "node:assert/strict";
import { test } from "node:test";
import { degreeName, libraryChart, moveKey, moveName, route } from "../electron/renderer/chord-sheet.js";
import { fretLayers, SCALES, toneMap } from "../electron/renderer/fretboard.js";
import { chordTones, degree, interval, parseChord, shapes, TUNING } from "../electron/renderer/chords.js";
import { chordParts, layout } from "../electron/renderer/chart-view.js";
import { arrange, chordTab, STYLES, strike, styleOf, programs, instruments } from "../electron/renderer/band.js";
import { checkBar, explain, readFrets, writeFrets } from "../electron/renderer/backing.js";

const chart = text => libraryChart({ title:"测试", chart:text });
const order = text => route(chart(text).blocks).map(i => i + 1);

test("格子的位置就是拍子：空格占一格，逗号不占", () => {
  const { blocks } = chart("[T44C-7 sW/G,W/F,|C F |T34C  F,|x  |   r|    Z");
  assert.deepEqual(blocks[0].play, [{beat:0,name:"Cm7"},{beat:2,name:"Cm7/G"},{beat:3,name:"Cm7/F"}]);
  assert.deepEqual(blocks[1].play.map(c => c.beat), [0,2]);
  assert.deepEqual(blocks[2].play.map(c => c.beat), [0,2]);
  assert.deepEqual(blocks[3].play, blocks[2].play);
  // 𝄏 重复前两小节，后面的空小节也算在内
  assert.deepEqual([blocks[4].play, blocks[5].play], [blocks[2].play, blocks[3].play]);
  assert.equal(blocks[5].right, "final");
});
test("段落之间补齐用的空格不算小节，一行最多 16 格", () => {
  const { blocks } = chart("[*AC   |F   ]        [*BG   |C   |F   |G   |C   Z");
  assert.equal(blocks.length, 7);
  assert.deepEqual(layout(blocks).map(r => r.bars.map(b => b.index)), [[0,1],[2,3,4,5],[6]]);
});
test("播放顺序展开反复、跳房子、D.S. al Coda 和次数", () => {
  assert.deepEqual(order("{C   |N1F   }|N2G   |C   Z"), [1,2,1,3,4]);
  assert.deepEqual(order("[C   ]{F   |G <3x>  }"), [1,2,3,2,3,2,3]);
  assert.deepEqual(order("[C   |SF   |G  Q|A   |D <D.S. al Coda>  ][QE   |C   Z"), [1,2,3,4,5,2,3,6,7]);
  assert.deepEqual(order("[C   |F <Fine>  |G   |A <D.C. al Fine>  Z"), [1,2,3,4,1,2]);
  // 没写 D.C. 的 Coda 只在最后一遍用
  assert.deepEqual(order("[C   |F  Q][QG   Z"), [1,2]);
});
test("移调按目标调选升降号", () => {
  assert.equal(moveKey("E", 1), "F");
  assert.equal(moveName("C#m7/G#", 2, true), "Ebm7/Bb");
  assert.equal(moveName("N.C.", 3), "N.C.");
  assert.deepEqual(chordParts("C#m7b5/B"), { root:"C", acc:"♯", quality:"ø7", bass:"B" });
});
test("和弦的组成音和度数，认不出的写法不猜", () => {
  const tones = name => parseChord(name).tones.sort((a,b) => a-b).join();
  assert.equal(tones("Cmaj7"), "0,4,7,11");
  assert.equal(tones("Cm7b5"), "0,3,6,10");
  assert.equal(tones("C7b9b5"), "0,1,4,6,10");
  assert.equal(tones("C69"), "0,2,4,7,9");
  assert.equal(parseChord("N.C."), null);
  assert.equal(degree(64, parseChord("C#m7")), "♭3");
  assert.equal(degree(67, parseChord("E7#9")), "♯9");
});
test("自动和弦按法都在和弦里，低音对，四品之内", () => {
  for (const name of ["C#m7","F#9","A/B","E6","G#7b13","Bbmaj7","Dm7b5","Cdim7","Gsus4"]) {
    const best = shapes(name)[0], sound = best.frets.flatMap((f, i) => f === null ? [] : [TUNING[i] + f]), pressed = best.frets.filter(f => f > 0);
    assert.ok(sound.every(m => chordTones(parseChord(name)).has(m % 12)), name);
    assert.equal(Math.min(...sound) % 12, parseChord(name).bass, name);
    assert.ok(Math.max(...pressed) - Math.min(...pressed) <= 3, name);
  }
});
test("每种风格都有鼓、贝斯和和弦，音符不越过小节；N.C. 只留鼓", () => {
  for (const style of Object.keys(STYLES)) for (const beats of [2,3,4,5]) {
    const make = name => arrange({ style, beats, play:[{beat:0,name}], next:"G7", seed:3 }, { bass:36, keys:[60] });
    const events = make("Cm7");
    assert.deepEqual([...new Set(events.map(e => e.part))].sort(), ["bass","comp","drums"], style + beats);
    assert.ok(events.every(e => e.at >= 0 && e.at < beats && e.long > 0 && e.vel > 0 && e.vel <= 1), style + beats);
    assert.ok(make("N.C.").every(e => e.part === "drums"));
  }
  const walk = arrange({ style:"swing", beats:4, play:[{beat:0,name:"Dm7"}], next:"G7", seed:3 }, { bass:36, keys:[60] }).filter(e => e.part === "bass");
  assert.equal(walk.length, 4);
  assert.equal(walk[0].midi % 12, 2);
  assert.ok([6,8].includes(walk[3].midi % 12), "最后一拍离 G 半音");
  assert.equal(styleOf("Medium Up Swing"), "swing");
  assert.equal(styleOf("Rock Ballad"), "ballad");
});
test("吉他谱和声音一致，同一拍从低音弦扫到高音弦", () => {
  const notes = chordTab("pop", [{beat:0,name:"E"}], 4), heard = strike(notes, 4, "guitar", "pop");
  assert.equal(heard.length, notes.length);
  const first = heard.filter(e => e.at === 0).sort((a,b) => a.delay - b.delay).map(e => e.midi);
  assert.deepEqual(first, [...first].sort((a,b) => a-b));
});
test("写谱前逐个校对：按不出来的报错，写完给出度数", () => {
  assert.deepEqual(readFrets("x46454"), [4,5,4,6,4,null]);
  assert.deepEqual(readFrets("x 10 12 12 11 10"), [10,11,12,12,10,null]);
  assert.throws(() => readFrets("4645"));
  const notes = checkBar(5, 4, [{beat:3,string:1,fret:4},{beat:1.5,string:2,fret:5,length:.5}]);
  assert.deepEqual(notes, [{beat:.5,string:2,fret:5,length:.5},{beat:2,string:1,fret:4}]);
  assert.deepEqual(explain(notes, [{beat:0,name:"C#m7"}]), { degrees:"1.5:E=♭3 3:A♭=5", outside:0 });
  assert.throws(() => checkBar(5, 4, [{beat:5,string:1,fret:4}]), /共 4 拍/);
  assert.throws(() => checkBar(5, 4, [{beat:1,string:1,fret:2},{beat:1,string:2,fret:9}]), /按不到/);
  assert.throws(() => checkBar(5, 4, [{beat:1,string:1,fret:2},{beat:1,string:1,fret:3}]), /两个音/);
  assert.equal(writeFrets([{string:5,fret:4},{string:1,fret:4}]), "x4xxx4");
});

test("指板标出 18 品内的全部和弦音，写音程", () => {
  const map = toneMap("F#7"), at = (string, fret) => map.find(n => n.string === string && n.fret === fret)?.label;
  assert.deepEqual([at(6,2), at(5,4), at(4,2), at(3,3), at(2,2), at(1,2)], ["R","5","♭7","3","5","R"]);
  assert.deepEqual([at(6,14), at(1,18), at(6,3)], ["R","3",undefined]);
  assert.equal(Math.max(...map.map(n => n.fret)), 18);
  assert.deepEqual(toneMap("N.C."), []);
  const names = chord => { const c = parseChord(chord); return [...chordTones(c)].map(t => interval(t, c)); };
  assert.deepEqual(names("C#m7"), ["R","♭3","5","♭7"]);
  assert.deepEqual(names("C6"), ["R","3","5","6"]);
  assert.deepEqual(names("Csus4"), ["R","4","5"]);
  assert.deepEqual(names("Cm7b5"), ["R","♭3","♭5","♭7"]);
  assert.deepEqual(names("Cdim7"), ["R","♭3","♭5","♭♭7"]);
  assert.deepEqual(names("A/B"), ["R","3","5","9"]);
});

test("段落、调名和后面几个和弦的级数", async () => {
  const { chordHome, degreeName, keyName, sections } = await import("../electron/renderer/chord-sheet.js");
  const blocks = Array.from({ length:20 }, (_, i) => ({ section:{ 0:"In", 4:"A", 12:"B" }[i] }));
  assert.deepEqual(sections(blocks).map(s => [s.name, s.from, s.to]), [["前奏",1,4],["A 段",5,12],["B 段",13,20]]);
  assert.deepEqual(["E major","C# minor","Bb major","F#m","G"].map(keyName), ["E 大调","C♯ 小调","B♭ 大调","F♯ 小调","G 大调"]);
  assert.deepEqual(["C#m7","F#7","A/B","E6"].map(c => degreeName(c, chordHome("E major"))), ["VIm","II","IV/V","I"]);
  assert.equal(chordHome(""), undefined);
});

test("播放位置匀着走，跳转时直接跟过去", async () => {
  const { steadyClock } = await import("../electron/renderer/motion.js");
  // 声卡每 20 毫秒才更新一次，画面 60 帧
  const clock = steadyClock(), shown = Array.from({ length:60 }, (_, i) => clock(Math.floor(i * 16 / 20) * .02, 1, i * 16));
  const steps = shown.slice(20).map((t, i) => t - shown[i + 19]);
  assert.ok(Math.min(...steps) > .012 && Math.max(...steps) < .02, steps.join());
  assert.equal(clock(5, 1, 976), 5);
});

test("时值：切分、附点、三连音、休止和 12/8", async () => {
  const { rhythm, beams } = await import("../electron/renderer/rhythm.js");
  const at = (...list) => list.map(([beat, length]) => ({ beat, string:1, fret:5, length }));
  const say = (...a) => rhythm(...a).map(m => (m.rest ? "r" : "") + m.shape[0] + (m.dot ? "." : "") + (m.tie ? "~" : "") + (m.triplet ? "3" : ""));
  assert.deepEqual(say(at([.5,.5],[1,.5],[1.5,.5],[2,1],[3,.5],[3.5,.5]), 4), ["re","e","e","e","q","e","e"]);
  assert.deepEqual(say(at([0,1.5],[1.5,.5],[2,1]), 4), ["q.","e","q","rq"]);
  assert.deepEqual(say(at([0,2.5]), 4), ["h","e~","re","rq"]);
  assert.deepEqual(say(at([0,1/3],[1/3,1/3],[2/3,1/3],[1,3]), 4), ["e3","e3","e3","h."]);
  assert.deepEqual(say(at([0,1/3],[1/3,2/3],[1,3]), 4, true).slice(0, 3), ["e","q","w"]);
  assert.deepEqual(say([], 4), []);
  for (const list of [at([.25,.25],[.5,1.25],[2.75,.25]), at([0,.3],[1,4])]) assert.ok(Math.abs(rhythm(list, 4).reduce((s, m) => s + m.long, 0) - 4) < .1);
  assert.deepEqual(beams(rhythm(at([0,.5],[.5,.5],[1,.25],[1.25,.25],[1.5,.5],[2,2]), 4)).map(g => g.length), [2,3,1]);
});

test("技巧能写、能校对、能响", async () => {
  const { checkBar, explain } = await import("../electron/renderer/backing.js");
  const good = checkBar(1, 4, [{ beat:1, string:2, fret:8, length:2, bend:2, tech:["vibrato"] }, { beat:3, string:3, fret:7, tech:["slide"] }, { beat:4, string:3, fret:9 }]);
  assert.deepEqual(good[0].tech, ["vibrato"]);
  assert.match(explain(good, [{ beat:0, name:"Am7" }]).degrees, /1:G=♭7→A=1/);
  assert.throws(() => checkBar(1, 4, [{ beat:1, string:1, fret:0, bend:2 }]), /空弦/);
  assert.throws(() => checkBar(1, 4, [{ beat:1, string:1, fret:5, tech:["release"] }]), /bend/);
  assert.throws(() => checkBar(1, 4, [{ beat:1, string:1, fret:5, tech:["slide"] }, { beat:2, string:1, fret:5 }]), /不同的品/);
  const [bent, slid, landed] = strike(good, 4, "solo", "pop");
  assert.deepEqual([bent.bend, bent.vibrato, slid.glide, landed.soft], [2, true, 2, true]);
  assert.equal(strike([{ beat:3, string:1, fret:5, tech:["slide"] }], 4, "solo", "pop", { after:[{ beat:0, string:1, fret:7 }] })[0].glide, 2);
});

test("PDF 上的级数按调换算，没写 m 就是大三和弦", async () => {
  const { readChord, readBar, chartXml, chartSource, revise } = await import("../electron/renderer/chart-make.js");
  const f = list => list.map(c => readChord(c, "F"));
  assert.deepEqual(f(["1","3","6m","5m7","4M7","2","5","17","4m6","b7","5/7","#4m7-5","1sus4"]), ["F","A","Dm","Cm7","Bbmaj7","G","C","F7","Bbm6","Eb","C/E","Bm7b5","Fsus4"]);
  assert.deepEqual([readChord("6m","Dm"), readChord("1","Bb"), readChord("3","D"), readChord("Bb-7","F"), readChord("CM7","C"), readChord("nc","C")], ["Dm","Bb","F#","Bbm7","Cmaj7","N.C."]);
  assert.throws(() => readChord("8","F"), /看不懂/);
  assert.throws(() => readChord("雖然","F"), /看不懂/);
  const at = t => readBar(t, "F", 4, 1).chords.map(c => [c.beat, c.name]);
  assert.deepEqual([at("1:3 2.5:6m"), at("5m7 17")], [[[0,"A"],[1.5,"Dm"]], [[0,"Cm7"],[2,"F7"]]]);
  for (const bad of ["", "1:3 6m", "5:1", "2:1 1:4", "% 1"]) assert.throws(() => readBar(bad, "F", 4, 7), /第 7 小节/);
  const source = { title:"A & <B>", key:"1=F", bpm:74, style:"soul", sections:[{ name:"主歌", bars:["1","3"] },{ name:"副歌", bars:["4","-"] }] };
  const old = chartSource(new TextEncoder().encode(chartXml(source)));
  assert.deepEqual([old.title, old.key, old.meter, old.sections], [source.title, "F", "4/4", source.sections]);
  assert.deepEqual(revise(old, { fix:[{ bar:4, chords:"4m6" }] }).sections[1].bars, ["4","4m6"]);
  assert.equal(revise(old, { append:true, sections:[{ name:"尾奏", bars:["1"] }] }).sections.length, 3);
  assert.throws(() => revise(old, { fix:[{ bar:5, chords:"1" }] }), /第 5 小节/);
  assert.throws(() => chartXml({ ...source, key:"H" }), /调号/);
});

test("做好的谱能发给 iReal：反复、跳房子、抢拍和长谱", async () => {
  const { sheetLink } = await import("../electron/ireal.mjs");
  const back = (...a) => { const p = decodeURIComponent(sheetLink(...a).slice("irealbook://".length)).split("="); return { title:p[0], text:p[5], blocks:chart(p[5]).blocks }; };
  const played = blocks => route(blocks).map(i => blocks[i].play.map(c => c.name).join(" "));
  const src = chart("{*AT44C   |N1F G }|N2G   ][*BA-7   |D7   |G   Z");
  const got = back({ title:"歌=1", composer:"", blocks:src.blocks }, null, "C", "Pop");
  assert.equal(got.title, "歌 1");
  assert.deepEqual(played(got.blocks), played(src.blocks));
  const early = { play:[{ beat:0, name:"A" },{ beat:1.5, name:"Dm" }], texts:[], left:"single", right:"single" };
  assert.deepEqual(back({ title:"x", blocks:[early] }, null, "F", "Pop").blocks[0].play, [{ beat:0, name:"A" },{ beat:2, name:"Dm" }]);
  const long = Array.from({ length:72 }, (_, i) => ({ ...early, play:[{ beat:0, name:i % 2 ? "F" : "C" }], section:i % 8 ? undefined : "主歌" }));
  assert.equal(back({ title:"x", blocks:long }, null, "F", "Pop").blocks.length, 72);
  assert.equal(back({ title:"x", blocks:long }, { from:3, to:6 }, "F", "Pop").blocks.length, 4);
});

test("级数：同一个和弦在大调和关系小调里各是几级", () => {
  const row = (names, tonic) => names.map(n => degreeName(n, tonic));
  assert.deepEqual(row(["F","Dm7","Gm7","C7","A","Bbm6","C/E","Bm7b5"],5), ["I","VIm","IIm","V","III","IVm","V/VII","♯IVø"]);
  assert.deepEqual(row(["Dm7","F","A7","Bb","N.C."],2), ["Im","♭III","V","♭VI",""]);
});

test("编配按显示调改写、保护手改和反复，失败时原稿不变",async()=>{
  const {patchArrangement,arrangementDiff}=await import("../electron/renderer/backing.js");
  const original=chart("[C   |F   |x   |G   Z").blocks;
  const base={harmony:{},chords:{4:{hand:true,notes:[],key:0}}};
  const change=bar=>({bar,harmony:[{beat:1,name:"Dmaj7"}]});
  assert.throws(()=>patchArrangement(original,base,[change(1),change(4)],2,false),/手动/);
  assert.throws(()=>patchArrangement(original,base,[change(2)],2,false),/反复/);
  assert.throws(()=>patchArrangement(original,base,[{bar:1,grips:[{beat:1,frets:"x12399"}]}],2,false),/跨度|跨了/);
  assert.deepEqual(base.harmony,{});
  const next=patchArrangement(original,base,[change(1)],2,false);
  assert.equal(next.harmony[1][0].name,"Cmaj7");
  const diff=arrangementDiff(original,base,next,2);
  assert.deepEqual(diff.map(d=>d.bar),[1]);
  assert.equal(diff[0].after.harmony[0].name,"Dmaj7");
});

test("音阶底图、调外和弦音与未知调性", () => {
  const scale = fretLayers("C", "A7", false);
  assert.equal(scale.dot(60).label, "R");
  assert.equal(scale.dot(61), null);
  const overlay = fretLayers("C", "A7", true);
  assert.equal(overlay.dot(60).dim, true);
  assert.deepEqual(overlay.dot(61), {label:"3",dim:false});
  assert.deepEqual(overlay.dot(69), {label:"R",dim:false});
  assert.equal(fretLayers("F♯m", "N.C.", true).dot(69).label, "♭3");
  assert.equal(fretLayers("B♭ minor", "", false).dot(70).label, "R");
  assert.equal(fretLayers("", "A7", false).dot(61).label, "3");
});

test("指板音阶：可指定种类，可跟随和弦根音", () => {
  const names = (key, chord, options) => { const l = fretLayers(key, chord, false, options); return Array.from({ length:12 }, (_, i) => l.dot(60 + i) && i).filter(i => i !== null); };
  assert.deepEqual(names("F", "", { scale:"majorPenta" }), [0,2,5,7,9]);
  assert.deepEqual(names("A minor", "", { scale:"minorBlues" }), [0,2,3,4,7,9]);
  assert.deepEqual(names("C", "G7", { scale:"altered", follow:true }), [1,3,5,7,8,10,11]);
  assert.deepEqual(names("C", "", { scale:"halfWhole" }), [0,1,3,4,6,7,9,10]);
  const auto = chord => fretLayers("C", chord, false, { follow:true }).title;
  assert.deepEqual(["Dm7","G7","Cmaj7","Bm7b5","Bdim7","Bb7","G7alt"].map(auto), ["D 多利亚","G 混合利底亚","C 大调","B 洛克里亚","B 全半减音阶","B♭ 混合利底亚","G 变化音阶"]);
  assert.equal(auto("N.C."), "C 大调");
  for (const [name, degrees] of Object.values(SCALES)) {
    const key = fretLayers("C", "", false, { scale:Object.keys(SCALES).find(k => SCALES[k][0] === name) }), steps = Array.from({ length:12 }, (_, i) => key.dot(60 + i)?.label).filter(Boolean);
    assert.deepEqual(steps, degrees.split(" "), name);
  }
});

test("乐器选择独立于风格和 TAB，默认保留原来的配器",async()=>{
  assert.deepEqual(programs("swing"),{comp:0,layer:undefined,bass:32,drums:0});
  assert.equal(programs("swing",{},true).comp,26);
  assert.deepEqual(programs("rock",{comp:"nylon",layer:"pad",bass:"electric",drums:"brush"},true),
    {comp:24,layer:89,bass:33,drums:40});
  const {readBank}=await import("../electron/renderer/synth.js");
  const {readFileSync}=await import("node:fs");
  const bytes=readFileSync(new URL("../node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2",import.meta.url));
  const bank=readBank(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
  for(const [part,choices] of Object.entries(instruments)) for(const [label,id] of Object.values(choices)) {
    if(id===undefined) continue;
    const notes=part==="drums"?[36,38,42,51]:part==="bass"?[32,48]:[48,64,76];
    for(const pitch of notes) assert.ok(bank(part==="drums"?128:0,id).some(r=>r.lo<=pitch && pitch<=r.hi),label+" "+pitch);
  }
});

test("混合谱保留输入，算法分配声部，续写按书面小节检查", async () => {
  const {chartXml,chartSource,revise}=await import("../electron/renderer/chart-make.js");
  const base={bar:1,beat:1,length:1,string:1,fret:0};
  const source={title:"A & B",key:"C",sections:[{name:"A",bars:["1:C 2.5:G"]}],
    tab:[base,{...base,string:2,fret:1},{...base,string:5,length:4,fret:3}]};
  const xml=chartXml(source);
  assert.match(xml,/<offset>36<\/offset>/);
  assert.match(xml,/<backup><duration>96<\/duration>/);
  assert.match(xml,/<chord\/>/);
  const old=chartSource(new TextEncoder().encode(xml));
  assert.deepEqual(old.tab,source.tab);
  const fixed=revise(old,{fix:[{bar:1,chords:"C"}]});
  assert.deepEqual(fixed.tab,source.tab);
  const more={append:true,sections:[{name:"B",bars:["-"]}],tab:[{...base,bar:2}]};
  assert.equal(revise(fixed,more).tab.length,4);
  assert.throws(()=>revise(fixed,{...more,tab:[base]}),/之后/);
  for (const [change,message] of [
    [{bar:2},/越界/],[{string:0},/弦号/],[{fret:23},/品位/],[{length:0},/时值/],
    [{beat:4.5},/超出/],[{beat:1.04},/对齐/],[{beat:1.5},/重叠/]
  ]) assert.throws(()=>chartXml({...source,tab:[base,{...base,...change}]}),message);
});
