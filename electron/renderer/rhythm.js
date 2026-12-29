// 六线谱的节奏：从每个音的起点和时长，算出符干、符杠、附点、连音线和休止符。只算不画。
const SHAPES = [[4,"whole"],[3,"half",1],[2,"half"],[1.5,"quarter",1],[1,"quarter"],[.75,"eighth",1],[.5,"eighth"],[.375,"sixteenth",1],[.25,"sixteenth"],[.125,"thirty"]];
const BEAMS = { eighth:1, sixteenth:2, thirty:3 };
const near = (a, b, by = .03) => Math.abs(a - b) < by;
const third = x => { const f = x - Math.floor(x + .03); return near(f, 1/3, .05) || near(f, 2/3, .05); };

/**
 * notes 的 beat 从 0 起，length 以拍计，没写就到下一个音。
 * 返回 [{ beat, long, shape, dot, beams, rest, tie, triplet }]，beat 和 long 仍是拍。compound 是 12/8 这类，一拍等于附点四分。
 */
export function rhythm(notes, beats, compound = false) {
  const onsets = [...new Set(notes.map(n => n.beat))].sort((a, b) => a - b), out = [];
  if (!onsets.length) return out;
  const triplets = new Set(compound ? [] : onsets.filter(third).map(b => Math.floor(b + .03)));
  function write(from, long, rest) {
    let at = from, left = long, tie = false;
    while (left > .1 && at < beats - .03) {
      const beat = Math.floor(at + .03), triplet = triplets.has(beat), inBeat = beat + 1 - at, unit = compound ? 1.5 : triplet ? 1.5 : 1;
      // 三连音拍里只写到拍尾；休止符不跨拍，除非正好从拍点起占满整拍
      let room = left;
      const onBeat = near(at, beat);
      if (triplet && !(onBeat && left > .97)) room = Math.min(left, inBeat);
      else if (rest) room = onBeat && left > .97 ? Math.min(left, onBeat && beat % 2 === 0 && left > 1.97 ? 2 : 1) : Math.min(left, inBeat);
      const whole = triplet && room > .97, scale = whole ? 1 : unit;
      const [value, shape, dot = 0] = SHAPES.find(([v]) => v <= room * scale + .04) ?? SHAPES.at(-1);
      const took = value / scale;
      out.push({ beat:at, long:took, shape, dot:!!dot, beams:BEAMS[shape] ?? 0, rest:!!rest, tie, triplet:triplet && !whole });
      at += took; left -= took; tie = !rest;
    }
    return at;
  }
  if (onsets[0] > .1) write(0, onsets[0], true);
  onsets.forEach((beat, i) => {
    const gap = (onsets[i+1] ?? beats) - beat, asked = Math.max(...notes.filter(n => n.beat === beat).map(n => n.length ?? gap));
    const long = gap - asked < .2 ? gap : asked;
    const end = write(beat, long, false);
    if (gap - long > .1) write(end, beat + gap - end, true);
  });
  return out;
}
/** 同一拍里相邻、带符尾的音连成一组 */
export function beams(marks) {
  const groups = [];
  for (const m of marks) {
    const last = groups.at(-1), open = last && !m.rest && m.beams && last.open && Math.floor(last.items[0].beat + .03) === Math.floor(m.beat + .03);
    if (open) last.items.push(m); else groups.push({ items:[m], open:!m.rest && m.beams > 0 });
  }
  return groups.map(g => g.items);
}

/** 滑音和击勾弦连到同一根弦的下一个音，最远到下一小节 */
export function connect(notes, beatsPerBar, firstBeat = 0) {
  for (const x of notes) if (x.tech?.some(t => t === "slide" || t === "legato")) {
    const edge = firstBeat + (Math.floor((x.beat - firstBeat) / beatsPerBar + 1e-6) + 2) * beatsPerBar - .01;
    const next = notes.filter(o => o.string === x.string && o.beat > x.beat + .01 && o.beat < edge).sort((a, b) => a.beat - b.beat)[0];
    if (next && next.midi !== x.midi) x.to = { beat:next.beat, up:next.midi > x.midi };
  }
  return notes;
}
/** 视频扒的谱：没有松手的时刻，时值按到下一个音算，配上节奏和连线 */
export function notate(score) {
  if (!score?.notes.length) return score;
  const { firstBeat, beatsPerBar } = score, bars = new Map();
  for (const n of score.notes) {
    const bar = Math.floor((n.beat - firstBeat) / beatsPerBar + 1e-6) + 1;
    if (!bars.has(bar)) bars.set(bar, []);
    bars.get(bar).push({ beat:n.beat - firstBeat - (bar - 1) * beatsPerBar });
  }
  return { ...score, notes:connect(score.notes.map(n => ({ ...n })), beatsPerBar, firstBeat), rhythm:new Map([...bars].map(([bar, notes]) => [bar, rhythm(notes, beatsPerBar)])) };
}

/** 技巧：谱上的记号、按钮和写谱校对共用 */
export const TECHNIQUES = { release:"推弦后放回", vibrato:"揉弦", legato:"击勾弦", slide:"滑到下一个音", slide_in:"滑入", slide_out:"滑出", dead:"闷音", palm:"手掌闷音", harmonic:"泛音" };
export const bendText = n => ({ 1:"½", 2:"full", 3:"1½", 4:"2" })[n] ?? "";
