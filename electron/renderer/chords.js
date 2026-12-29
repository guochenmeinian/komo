// 和弦名 → 组成音、指板按法。谱面显示、伴奏、吉他谱和写谱校对都用这一份。
export const TUNING = [64, 59, 55, 50, 45, 40];
const LETTER = { C:0, D:2, E:4, F:5, G:7, A:9, B:11 };
const NAMES = ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"];
const DEGREES = ["1","♭9","9","♭3","3","11","♯11","5","♭13","13","♭7","7"];
export const noteName = midi => NAMES[(midi % 12 + 12) % 12];
export const pitchOf = name => (LETTER[name[0]] + (name[1] === "#" || name[1] === "♯" ? 1 : name[1] === "b" || name[1] === "♭" ? 11 : 0)) % 12;
export const ascii = s => s.replaceAll("♯","#").replaceAll("♭","b");

/** 认不出的写法返回 null，调用方只打拍子，不猜 */
export function parseChord(name) {
  const m = /^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/.exec(ascii(name.trim()));
  if (!m) return null;
  let q = m[2].replace(/[()\s]/g,"").replace(/^(min|-)/,"m").replace(/M(?=7|9|11|13|$)|Δ|△|\^/g,"maj").replace(/^m-/,"m")
    .replace(/^(ø|h)7?/,"m7b5").replace(/^(°|o)/,"dim").replace(/^aug|^\+/,"#5").replace(/^dom/,"");
  if (!/^(m(?!aj))?(maj)?(dim)?(alt|5|2|4|6|69|7|9|11|13)?((maj|alt|sus|add|omit|no|b|#)?\d{0,2})*$/.test(q)) return null;
  const minor = /^m(?!aj)/.test(q), dim = q.startsWith("dim"), alt = q.includes("alt"), sus = /sus/.test(q) || q === "4";
  const has = s => q.includes(s), tones = new Set([0]);
  const only2 = /^2|sus2/.test(q);
  if (q !== "5" && !sus && !only2) tones.add(minor || dim ? 3 : 4);
  if (only2) tones.add(2); else if (sus) tones.add(5);
  if (has("susadd3")) tones.add(4);
  if (dim || has("b5")) tones.add(6); else if (has("#5") || alt) tones.add(8); else tones.add(7);
  const core = q.replace(/add\d+|[b#]\d+|69|sus\d?/g,"");
  if (/maj(7|9|11|13)/.test(core)) tones.add(11);
  else if (dim && /7/.test(core)) tones.add(9);
  else if (/7|9|11|13/.test(core) || alt) tones.add(10);
  if (/6/.test(q.replace(/[b#]6/g,""))) tones.add(9);
  if (/[b#]?6/.test(q) && has("b6")) { tones.delete(9); tones.add(8); }
  const plain = q.replace(/[b#]\d+/g,"");
  if (/9|13/.test(plain) && !has("b9") && !has("#9")) tones.add(2);
  if (has("b9") || alt) tones.add(1);
  if (has("#9") || alt) tones.add(3);
  if (/11/.test(plain) || has("add4")) tones.add(5);
  if (has("#11")) tones.add(6);
  if (/13/.test(plain)) tones.add(9);
  if (has("b13")) tones.add(8);
  const root = pitchOf(m[1]);
  return { root, bass:m[3] ? pitchOf(m[3]) : root, tones:[...tones], third:tones.has(4) ? 4 : tones.has(3) ? 3 : sus ? 5 : undefined };
}
export const chordTones = c => new Set([...c.tones.map(t => (c.root + t) % 12), c.bass]);
/** 一个音在和弦里是几度：写 solo 后拿来自查 */
export const degree = (midi, c) => { const n = ((midi - c.root) % 12 + 12) % 12; return n === 3 && c.tones.includes(4) ? "♯9" : DEGREES[n]; };
/** 指板上写的音程：根音是 R，按和弦的写法叫（C6 的 A 是 6，Csus4 的 F 是 4，Cdim7 的 A 是 ♭♭7） */
export function interval(midi, c) {
  const n = ((midi - c.root) % 12 + 12) % 12, has = t => c.tones.includes(t), seventh = has(10) || has(11), third = has(3) || has(4);
  if (n === 0) return "R";
  if (n === 2 && has(2) && !third && !has(5)) return "2";
  if (n === 5 && has(5) && !third) return "4";
  if (n === 6 && has(6) && !has(7)) return "♭5";
  if (n === 8 && has(8) && !has(7)) return "♯5";
  if (n === 9 && !seventh) return has(3) && has(6) ? "♭♭7" : "6";
  return degree(midi, c);
}

const cache = new Map();
/** 所有好按的指法：食指以上四品之内、最多四根手指、低音在最低的弦上、三音七音都在。每项是 1–6 弦的品位，null 不弹 */
export function shapes(name) {
  if (cache.has(name)) return cache.get(name);
  const c = parseChord(name), found = [];
  if (c) {
    const tones = chordTones(c), need = c.tones.filter(t => t && t !== 7).slice(0, 3).map(t => (c.root + t) % 12);
    for (let low = 1; low <= 11; low++) for (const bassString of [6,5,4]) {
      const pick = Array(6).fill(null);
      const walk = string => {
        if (string === 0) return keep();
        const open = TUNING[string-1] % 12, choices = [];
        for (let f = low; f < low + 4; f++) if (string === bassString ? (open+f) % 12 === c.bass : tones.has((open+f) % 12)) choices.push(f);
        if (low <= 3 && (string === bassString ? open === c.bass : tones.has(open))) choices.push(0);
        if (string !== bassString) choices.push(null);
        for (const f of choices) { pick[string-1] = f; walk(string-1); }
        pick[string-1] = null;
      };
      const keep = () => {
        const used = pick.map((f, i) => f === null ? null : (TUNING[i]+f) % 12), sound = used.filter(p => p !== null);
        if (sound.length < 3 || need.some(p => !sound.includes(p))) return;
        const pressed = pick.filter(f => f > 0), min = Math.min(...pressed), barre = pressed.filter(f => f === min).length > 1 && !pick.includes(0);
        const fingers = pressed.length - (barre ? pressed.filter(f => f === min).length - 1 : 0);
        if (fingers > 4 || (pressed.length && min !== low && low > 1)) return;
        const strings = pick.flatMap((f, i) => f === null ? [] : [i]), gaps = strings.at(-1) - strings[0] + 1 - strings.length;
        const span = pressed.length ? Math.max(...pressed) - min : 0;
        found.push({ frets:[...pick], at:min === Infinity ? 0 : min, cost:gaps * 2.5 + span * .6 + fingers * .35 - new Set(sound).size * .9 - Math.min(sound.length, 5) * .7 + (sound.includes(c.root) ? 0 : 1) });
      };
      walk(bassString);
    }
  }
  const unique = [...new Map(found.map(s => [s.frets.join(), s])).values()].sort((a, b) => a.cost - b.cost).slice(0, 24);
  cache.set(name, unique);
  return unique;
}
/** 从上一个把位过来最顺手的按法 */
export function grip(name, from = 3) {
  return shapes(name).reduce((best, s) => { const cost = s.cost + Math.abs(s.at - from) * .45; return !best || cost < best.total ? { ...s, total:cost } : best; }, null);
}
