// 伴奏编配：给一小节的和弦和下一个和弦，写出鼓、贝斯、和弦乐器在第几拍弹什么。
// 只算音符，不碰声音；同一首歌同一遍的结果固定，换一遍会变化。
import { grip, parseChord, TUNING } from "./chords.js";

const KICK = 36, STICK = 37, SNARE = 38, HAT = 42, FOOT = 44, OPEN = 46, CRASH = 49, RIDE = 51, SHAKER = 70, CONGA = 63, LOW_CONGA = 64, BELL = 56;
/** bass / comp 是 General MIDI 音色号；strum 是吉他谱里默认的扫弦位置；bpm 是这类曲子的常见速度 */
export const STYLES = {
  pop:    { name:"流行", bpm:104, bass:33, comp:4,  strum:[0,1.5,2.5] },
  ballad: { name:"慢歌", bpm:72,  bass:33, comp:0,  strum:[0,1,2,3] },
  rock:   { name:"摇滚", bpm:120, bass:34, comp:27, strum:[0,.5,1.5,2,2.5,3.5] },
  folk:   { name:"民谣", bpm:96,  bass:32, comp:25, strum:[0,1,1.5,2.5,3] },
  soul:   { name:"灵魂乐", bpm:92, bass:33, comp:4,  strum:[0,1.5,3] },
  funk:   { name:"放克", bpm:104, bass:33, comp:27, strum:[0,.75,1.5,2.5,3.25] },
  disco:  { name:"迪斯科", bpm:118, bass:33, comp:27, strum:[0,.5,1.5,2,2.5,3.5] },
  swing:  { name:"摇摆", bpm:140, bass:32, comp:0,  strum:[0,1.5], swing:true },
  shuffle:{ name:"布鲁斯", bpm:112, bass:33, comp:27, strum:[0,1.5,2.5], swing:true },
  bossa:  { name:"波萨诺瓦", bpm:132, bass:32, comp:24, strum:[0,1.5,3] },
  latin:  { name:"拉丁", bpm:150, bass:32, comp:0,  strum:[0,1.5,2.5,3.5] },
  reggae: { name:"雷鬼", bpm:76,  bass:33, comp:27, strum:[.5,1.5,2.5,3.5] },
  waltz:  { name:"华尔兹", bpm:120, bass:32, comp:0, strum:[0,1,2], swing:true },
};
const harmony = {piano:["钢琴",0],epiano:["电钢琴",4],organ:["风琴",16],nylon:["尼龙吉他",24],steel:["钢弦吉他",25],jazz:["爵士吉他",26],clean:["清音电吉他",27],strings:["弦乐",48],pad:["柔和合成器",89]};
export const instruments = {
  comp:{auto:["跟随风格"],...harmony},
  layer:{off:["关闭"],...harmony},
  bass:{auto:["跟随风格"],upright:["低音提琴",32],electric:["电贝斯",33],pick:["拨片贝斯",34],fretless:["无品贝斯",35],synth:["合成贝斯",38]},
  drums:{auto:["标准鼓",0],room:["房间鼓",8],jazz:["爵士鼓",32],brush:["鼓刷",40]}
};
export function programs(style, choices={}, guitar=false) {
  const gt=style==="bossa" ? 24 : ["swing","waltz"].includes(style) ? 26 : ["folk","ballad"].includes(style) ? 25 : 27;
  return {comp:instruments.comp[choices.comp]?.[1] ?? (guitar ? gt : STYLES[style].comp),
    layer:instruments.layer[choices.layer]?.[1],
    bass:instruments.bass[choices.bass]?.[1] ?? STYLES[style].bass,
    drums:instruments.drums[choices.drums]?.[1] ?? 0};
}
// 各声部的音量，按离线渲染量出来的响度配平；刷得短的和轻的鼓要补一点
const QUIET = { swing:1.9, waltz:1.7, folk:1.5, ballad:1.4, bossa:1.3, latin:1.2 }, SHORT = { funk:2.1, disco:1.8, reggae:2.3, shuffle:1.6, rock:1.5 };
export const levels = style => ({ drums:1.05 * (QUIET[style] ?? 1), bass:.42, comp:.42 * (SHORT[style] ?? 1), guitar:.62 });
export function styleOf(text = "", beats = 4) {
  const s = text.toLowerCase();
  if (beats === 3 && /waltz|swing/.test(s)) return "waltz";
  return [[/bossa/,"bossa"],[/latin|samba|afro|tango|salsa|cuban/,"latin"],[/reggae/,"reggae"],[/shuffle|blues/,"shuffle"],[/ballad/,"ballad"],[/funk/,"funk"],[/disco|electro/,"disco"],
    [/soul|r'?n'?b/,"soul"],[/folk|country/,"folk"],[/swing|jazz|bebop/,"swing"],[/rock/,"rock"],[/waltz/,"waltz"]].find(([r]) => r.test(s))?.[1] ?? "pop";
}
/** 摇摆：后半拍推迟到三连音的第三个 */
export const swung = (at, style) => STYLES[style].swing && Math.abs(at % 1 - .5) < .01 ? at + 1/6 : at;

const random = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
/** 离 around 最近的、落在 lo–hi 里的这个音名 */
function near(pc, around, lo, hi) {
  let best = 0, gap = Infinity;
  for (let m = lo + ((pc - lo) % 12 + 12) % 12; m <= hi; m += 12) if (Math.abs(m - around) < gap) { best = m; gap = Math.abs(m - around); }
  return best;
}
/** 键盘左手不弹低音：三音七音在中间，离上一个和弦最近的转位 */
export function voice(chord, last = [60]) {
  const order = [chord.third, ...chord.tones.filter(t => [10,11,9].includes(t)), ...chord.tones.filter(t => [1,2,3,5,6,8].includes(t) && t !== chord.third), 7, 0].filter((t, i, all) => t !== undefined && (chord.tones.includes(t)) && all.indexOf(t) === i);
  const pcs = order.slice(0, 4).map(t => (chord.root + t) % 12).sort((a, b) => a - b), center = last.reduce((a, b) => a + b, 0) / last.length;
  let best, cost = Infinity;
  for (let turn = 0; turn < pcs.length; turn++) for (const low of [48, 60]) {
    const notes = [];
    for (let i = 0; i < pcs.length; i++) { let m = low + pcs[(turn + i) % pcs.length]; while (notes.length && m <= notes.at(-1)) m += 12; notes.push(m); }
    const mid = notes.reduce((a, b) => a + b, 0) / notes.length, c = Math.abs(mid - center) + Math.abs(mid - 62) * .6 + (notes[0] < 50 || notes.at(-1) > 76 ? 9 : 0);
    if (c < cost) { cost = c; best = notes; }
  }
  return best;
}

function drums(style, n, compound, r, fill, first) {
  const out = [], hit = (midi, at, vel) => { if (at < n - .01) out.push({ part:"drums", midi, at:swung(at, style), long:.2, vel }); };
  const each = (step, f) => { for (let at = 0; at < n - .01; at += step) f(at); };
  if (first) hit(CRASH, 0, .5);
  if (compound) {
    for (let b = 0; b < n; b++) for (const t of [0, 1/3, 2/3]) out.push({ part:"drums", midi:HAT, at:b + t, long:.2, vel:t ? .32 : .5 });
    for (let b = 0; b < n; b++) hit(b % 2 ? SNARE : KICK, b, .7);
    if (n >= 4) out.push({ part:"drums", midi:KICK, at:1 + 2/3, long:.2, vel:.5 });
    return out;
  }
  if (style === "swing" || style === "waltz") {
    each(1, at => hit(RIDE, at, at % 2 ? .56 : .47));
    for (let at = 1; at < n; at += 2) if (n !== 3 || at === 1) hit(RIDE, at + .5, .36);
    each(1, at => { if (n === 3 ? at > 0 : at % 2) hit(FOOT, at, .45); hit(KICK, at, n === 3 && at === 0 ? .42 : .2); });
    if (r() < .5) hit(r() < .7 ? SNARE : KICK, [1.5, 2.5, 3.5, .5][Math.floor(r() * 4)], .26);
    if (fill) for (const at of [2, 2.5, 3, 3.5]) hit(SNARE, at, .3 + at * .07);
    return out;
  }
  if (n === 3) {
    each(.5, at => hit(HAT, at, at % 1 ? .3 : .44));
    hit(KICK, 0, .74); hit(style === "ballad" || style === "folk" ? STICK : SNARE, 2, .55);
    return out;
  }
  if (style === "bossa") {
    each(.5, at => hit(HAT, at, at % 1 ? .25 : .36));
    for (const at of [0, 2]) { hit(KICK, at, .5); hit(KICK, at + 1.5, .36); }
    for (const at of first === undefined && r() < .5 ? [1, 2.5] : [0, 1.5, 3]) hit(STICK, at, .46);
  } else if (style === "latin") {
    each(.5, at => hit(SHAKER, at, at % 1 ? .3 : .46));
    each(1, at => hit(BELL, at, .3));
    hit(KICK, 0, .55); hit(KICK, 2.5, .45); hit(CONGA, 1, .45); hit(LOW_CONGA, 3, .52); hit(LOW_CONGA, 3.5, .48);
  } else if (style === "reggae") {
    each(.5, at => hit(HAT, at, at % 1 ? .46 : .3));
    hit(KICK, 2, .78); hit(STICK, 2, .66); if (r() < .3) hit(OPEN, 3.5, .35);
  } else if (style === "disco") {
    each(1, at => { hit(KICK, at, .78); hit(HAT, at, .36); hit(OPEN, at + .5, .4); });
    hit(SNARE, 1, .68); hit(SNARE, 3, .7);
  } else if (style === "funk") {
    each(.25, at => hit(HAT, at, at % 1 ? at % .5 ? .22 : .36 : .5));
    hit(KICK, 0, .82); hit(KICK, 2.5, .68); if (r() < .6) hit(KICK, 1.75, .5);
    hit(SNARE, 1, .74); hit(SNARE, 3, .76); hit(SNARE, 2.25, .18); if (r() < .5) hit(SNARE, 3.75, .2);
  } else if (style === "ballad") {
    each(.5, at => hit(HAT, at, at % 1 ? .24 : .36));
    hit(KICK, 0, .62); hit(KICK, 2, .4); hit(KICK, 2.5, .46); hit(STICK, 1, .55); hit(STICK, 3, .58);
  } else if (style === "folk") {
    each(.5, at => hit(SHAKER, at, at % 1 ? .28 : .42));
    hit(KICK, 0, .56); hit(KICK, 2, .5); hit(STICK, 1, .42); hit(STICK, 3, .46);
  } else {
    each(.5, at => hit(HAT, at, at % 1 ? .34 : .5));
    hit(KICK, 0, .84); hit(SNARE, 1, .74); hit(SNARE, 3, .76); hit(KICK, 2, style === "rock" ? .74 : .3); hit(KICK, 2.5, .68);
    if (style !== "rock" && r() < .5) hit(KICK, 1.5, .5);
  }
  if (fill && n >= 4) {
    const from = n - 1, tail = out.filter(e => e.at < from);
    out.splice(0, out.length, ...tail);
    [SNARE, SNARE, 47, 43].forEach((m, i) => out.push({ part:"drums", midi:m, at:from + i / 4, long:.2, vel:.5 + i * .08 }));
  }
  return out;
}

function bassLine(style, parts, n, next, state, r) {
  const out = [], put = (at, midi, long, vel = .72) => { if (at < n - .01) out.push({ part:"bass", midi, at:swung(at, style), long, vel }); };
  parts.forEach(({ chord, at, long }, i) => {
    if (!chord) return;
    const to = parts[i + 1]?.chord ?? next, root = near(chord.bass, state.bass, 28, 45), pitch = t => (chord.root + t) % 12, fifth = chord.tones.includes(7) ? 7 : chord.tones.includes(6) ? 6 : 8;
    const five = near(pitch(fifth), root + 3, 28, 50);
    if (style === "swing" || style === "shuffle" && long >= 4 || style === "waltz") {
      const count = Math.max(1, Math.round(long)), line = [root];
      const boogie = [0, chord.third ?? 4, fifth, chord.tones.includes(10) ? 10 : 9].map(t => root - chord.bass % 12 + chord.root % 12 + t);
      for (let k = 1; k < count; k++) {
        if (k === count - 1 && to) { const goal = near(to.bass, line.at(-1), 28, 45); line.push(goal + (goal > line.at(-1) ? -1 : 1)); }
        else if (style === "shuffle" && chord.bass === chord.root) line.push(boogie[k % 4]);
        else { const up = line.at(-1) < 38, options = chord.tones.map(t => near(pitch(t), line.at(-1) + (up ? 4 : -4), 28, 50)).filter(m => m !== line.at(-1)); line.push(options[Math.floor(r() * options.length)] ?? five); }
      }
      line.forEach((m, k) => put(at + k, m, .92, k % 2 ? .7 : .76));
      state.bass = line.at(-1);
      return;
    }
    const pattern = {
      bossa:[[0,0,1.4],[1.5,1,.5],[2,1,1.4],[3.5,0,.5]], latin:[[0,0,1.2],[1.5,1,1],[3,2,.9]], reggae:[[0,0,.8],[1.5,0,.4],[2,1,.8],[3,2,.8]], funk:[[0,0,.6],[.75,0,.2],[1.5,2,.4],[2.5,0,.4],[3.25,1,.3],[3.5,2,.4]],
      disco:[[0,0,.4],[.5,2,.4],[1,0,.4],[1.5,2,.4],[2,0,.4],[2.5,2,.4],[3,0,.4],[3.5,2,.4]], rock:[0,.5,1,1.5,2,2.5,3,3.5].map(b => [b,0,.45]), ballad:[[0,0,1.9],[2,0,1.4],[3.5,1,.45]], folk:[[0,0,1.8],[2,1,1.8]],
      soul:[[0,0,1.2],[1.5,0,.4],[2.5,1,.4],[3,2,.8]], shuffle:[[0,0,.9],[1,1,.9],[2,0,.9],[3,1,.9]], pop:[[0,0,1.4],[1.5,0,.45],[2,0,1.3],[3.5,1,.45]],
    }[style];
    const octave = root + 12 <= 52 ? root + 12 : root;
    for (const [b, which, d] of pattern) if (b < long - .01) put(at + b, [root, five, octave][which], Math.min(d, long - b), b ? .64 : .78);
    // 换和弦前半拍，用离下一个根音半音的音带过去
    if (to && at + long >= n - .01 && long >= 2 && r() < .3 && ["pop","soul","rock","funk"].includes(style)) {
      const goal = near(to.bass, root, 28, 45);
      if (Math.abs(goal - root) > 2) { const last = out.findLast(e => e.part === "bass"); if (last.at >= n - .6) last.midi = goal + (goal > root ? -1 : 1); }
    }
    state.bass = root;
  });
  return out;
}

/** 这一小节吉他怎么扫：[{ beat, name }]。谱上写的和听到的是同一份 */
export function strums(style, play, n, compound = false) {
  const times = compound ? Array.from({ length:n }, (_, i) => i) : STYLES[style].strum.filter(b => b < n), hits = [];
  play.forEach((c, i) => {
    const end = play[i+1]?.beat ?? n;
    if (c.name === "N.C.") return;
    const inside = times.filter(b => b >= c.beat - .01 && b < end - .01);
    if (style !== "reggae" && !inside.includes(c.beat)) inside.unshift(c.beat);
    hits.push(...inside.filter((b, k) => !k || b - inside[k-1] > .3 || style === "funk").map(beat => ({ beat, name:c.name })));
  });
  return hits;
}
/** 默认的吉他和弦谱。state.at 是左手现在的把位 */
export function chordTab(style, play, n, compound, state = { at:3 }) {
  return strums(style, play, n, compound).flatMap(({ beat, name }) => {
    const g = grip(name, state.at);
    if (!g) return [];
    state.at = g.at || state.at;
    return g.frets.flatMap((fret, i) => fret === null ? [] : [{ beat, string:i + 1, fret }]);
  });
}
/** 吉他谱 → 声音。同一拍的几个音从低音弦扫到高音弦。before / after 是前后小节的音，连线和滑音跨小节时要用 */
export function strike(notes, n, part, style, { before = [], after = [] } = {}) {
  const beats = [...new Set(notes.map(x => x.beat))].sort((a, b) => a - b), has = (x, t) => x?.tech?.includes(t);
  const line = [...before.map(x => ({ ...x, beat:x.beat - 1e3 })), ...notes, ...after.map(x => ({ ...x, beat:x.beat + n }))].sort((a, b) => a.beat - b.beat);
  // 一句里有轻重：长音和正拍重，十六分经过音轻，往高处走渐强；时间上也不像节拍器那样死
  const high = Math.max(...notes.map(x => TUNING[x.string - 1] + x.fret)), low = Math.min(...notes.map(x => TUNING[x.string - 1] + x.fret));
  const accent = x => {
    if (part !== "solo") return .78 + (x.beat % 1 ? -.05 : .03);
    const part16 = Math.abs(x.beat * 2 % 1) > .1, rise = high > low ? (TUNING[x.string - 1] + x.fret - low) / (high - low) : .5;
    return Math.max(.42, Math.min(.98, .6 + (x.beat % 1 < .02 ? .1 : 0) + (part16 ? -.12 : 0) + ((x.length ?? .5) >= 1 ? .1 : 0) + rise * .12 + Math.sin(x.beat * 37 + x.fret * 11) * .03));
  };
  const late = x => part === "solo" ? .009 + Math.sin(x.beat * 53 + x.string * 7) * .006 : 0;
  return notes.map(x => {
    const same = notes.filter(o => o.beat === x.beat).sort((a, b) => b.string - a.string), string = line.filter(o => o.string === x.string), at = string.findIndex(o => o.beat === x.beat);
    const next = string[at+1], previous = string[at-1], chord = same.length > 2, following = beats[beats.indexOf(x.beat) + 1] ?? n;
    const joined = next && (has(x, "slide") || has(x, "legato"));
    const end = joined ? Math.min(next.beat, n) : Math.min(next?.beat ?? n, chord ? following : x.beat + (x.length ?? Math.max(1, following - x.beat)), n);
    const soft = has(previous, "legato") || has(previous, "slide"), dead = has(x, "dead"), palm = has(x, "palm");
    // 自然泛音：12、7、5 品分别是空弦上方八度、十二度和两个八度
    const pitch = has(x, "harmonic") ? ({ 12:12, 7:19, 5:24 })[x.fret] ?? x.fret + 12 : x.fret;
    return { part, midi:TUNING[x.string - 1] + pitch, at:swung(x.beat, style), delay:late(x) + (chord ? same.indexOf(x) * .011 : 0), long:dead ? .07 : palm ? Math.min(.35, end - x.beat) : Math.max(.2, end - x.beat),
      vel:(chord ? .5 + (x.beat % 1 ? -.05 : .03) : accent(x)) * (soft ? .8 : dead ? .7 : 1),
      ...(x.bend ? { bend:x.bend, release:has(x, "release") } : {}), ...(has(x, "vibrato") ? { vibrato:true } : {}), ...(soft ? { soft:true } : {}), ...(dead || palm ? { muted:true } : {}),
      ...(has(x, "slide") && next ? { glide:next.fret - x.fret } : {}), ...(has(x, "slide_in") ? { from:-2 } : {}), ...(has(x, "slide_out") ? { fall:true } : {}) };
  });
}

export function arrange({ style, beats:n, compound = false, play, next, seed = 1, fill = false, first = false }, state) {
  const r = random(seed), parts = play.map((c, i) => ({ chord:parseChord(c.name), at:c.beat, long:(play[i+1]?.beat ?? n) - c.beat }));
  const family = STYLES[style], out = [...drums(style, n, compound, r, fill, first)];
  if (compound) {
    for (const { chord, at, long } of parts) if (chord) {
      const root = state.bass = near(chord.bass, state.bass, 28, 45);
      for (let b = 0; b < long; b++) { out.push({ part:"bass", midi:b % 2 ? near((chord.root + 7) % 12, root + 3, 28, 50) : root, at:at + b, long:.62, vel:.72 }); if (b + 1 < long || long === 1) out.push({ part:"bass", midi:root, at:at + b + 2/3, long:.3, vel:.5 }); }
    }
  } else out.push(...bassLine(style, parts, n, parseChord(next ?? "") , state, r));
  const plan = [];
  if (compound) parts.forEach(p => { for (let b = 0; b < p.long; b++) plan.push([p, p.at + b, .9]); });
  else if (style === "swing") parts.forEach(p => {
    if (p.long < 3) plan.push([p, p.at + (r() < .3 ? .5 : 0), .8]);
    else for (const b of [[0,1.5],[.5,2.5],[1,2.5],[0,2.5],[1.5,3]][Math.floor(r() * 5)]) plan.push([p, p.at + b, b === 0 ? 1.1 : .45]);
  });
  else for (const p of parts) for (const h of strums(style, [{ beat:p.at, name:"C" }], p.at + p.long)) plan.push([p, h.beat, null]);
  plan.forEach(([p, at, long], i) => {
    if (!p.chord || at >= n) return;
    const notes = state.keys = family.comp >= 24 ? voice(p.chord, state.keys) : voice(p.chord, state.keys), until = Math.min(plan[i+1]?.[1] ?? n, p.at + p.long);
    const short = { funk:.18, reggae:.22, disco:.25, swing:long, latin:.4 }[style] ?? (until - at) * .95;
    notes.forEach((midi, k) => out.push({ part:"comp", midi, at:swung(at, style), delay:family.comp >= 24 ? k * .009 : 0, long:Math.min(short, until - at + .1), vel:.5 + (at % 1 ? -.03 : .05) }));
  });
  return out;
}
