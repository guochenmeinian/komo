// iReal Pro's public custom chart protocol. Build links here, never open a renderer-supplied URL.
const qualities = new Set("5 2 add9 + o h sus ^ - ^7 -7 7 7sus h7 o7 ^9 ^13 6 69 ^7#11 ^9#11 ^7#5 -6 -69 -^7 -^9 -9 -11 -7b5 h9 -b6 -#5 9 7b9 7#9 7#11 7b5 7#5 9#11 9b5 9#5 7b13 7#9#5 7#9b5 7#9#11 7b9#11 7b9b5 7b9#5 7b9#9 7b9b13 7alt 13 13#11 13b9 13#9 7b9sus 7susadd3 9sus 13sus 7b13sus 11 min13 maj13#11 maj7b5 maj7#9".split(" "));
const root = /^(?:[A-G]|[ACDFG]#|[ABDEG]b)$/;
const ascii = s => s.replaceAll("♯","#").replaceAll("♭","b");

function chord(name) {
  const value = ascii(name.trim());
  if (/^N\.?C\.?$/i.test(value)) return "n";
  const match = /^([A-G][b#]?)([^/]*)(?:\/([A-G][b#]?))?$/.exec(value);
  if (match && root.test(match[1]) && (!match[3] || root.test(match[3]))) {
    const q = qualities.has(match[2]) ? match[2] : match[2].replace(/^maj$|^M$/, "").replace(/^maj|^M|^Δ/, "^")
      .replace(/^min|^m/, "-").replace(/^dim|^°/, "o").replace(/^aug$/, "+")
      .replace(/^ø/, "h").replace(/sus4$/, "sus").replace(/^sus2$/, "2").replace(/^-maj/, "-^");
    if (!q || qualities.has(q)) return match[1] + q + (match[3] ? "/" + match[3] : "");
  }
  throw Error("iReal Pro 暂不支持此和弦写法「" + name + "」，请先核对谱面。");
}

export function searchLink(title) {
  if (typeof title !== "string" || !title.trim() || title.length > 256) throw Error("请输入曲名");
  return "irealb://search?" + encodeURIComponent(title.trim());
}

function check(key, style) {
  if (typeof key !== "string" || !/^(C|Db|D|Eb|E|F|Gb|G|Ab|A|Bb|B|A-|Bb-|B-|C-|C#-|D-|Eb-|E-|F-|F#-|G-|G#-)$/.test(key) ||
      !["Pop","Rock","Medium Swing","Ballad","Bossa Nova"].includes(style)) throw Error("请选择调号和风格");
}
const LETTERS = { 前奏:"i", 主歌:"v", 副歌:"B", 间奏:"C", 桥段:"D", 尾奏:"D" };
/** 打开着的和弦谱 → iReal。一行 16 格，超过 48 小节时把和弦少的小节排成 2 格 */
export function sheetLink({ title, composer, blocks }, range, key, style) {
  if (!Array.isArray(blocks) || !blocks.length) throw Error("这份资料没有和弦");
  check(key, style);
  const whole = !range, { from, to } = range ?? { from:1, to:blocks.length };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > blocks.length) throw Error("请选择有效的小节范围");
  const meter = blocks.slice(0, from).findLast(b => b.meter)?.meter ?? [4,4], list = blocks.slice(from - 1, to), tight = list.length > 48;
  let [n, unit] = meter, used = 0, out = "", joined = true;
  list.forEach((b, i) => {
    if (b.meter) [n, unit] = b.meter;
    if (unit !== 4 || n < 2 || n > 6) throw Error("发送到 iReal Pro 目前只支持 2/4 到 6/4 拍");
    // iReal 只能在整拍换和弦：抢在 2.5 拍的落到第 3 拍
    const at = new Map(b.play.map(c => [Math.min(n - 1, Math.ceil(c.beat - .01)), c.name]));
    let cells = Array.from({ length:n }, (_, k) => at.get(k));
    if (tight && n === 4 && !cells[1] && !cells[3]) cells = [cells[0], cells[2]];
    used += cells.length;
    const next = list[i+1], start = whole && b.left === "repeat", end = whole && b.right === "repeat";
    out += start ? "{" : !i || b.section ? "[" : joined ? "" : "|";
    if (b.section) out += "*" + (/^[A-D]$/.test(b.section) ? b.section : LETTERS[b.section] ?? "A");
    if (!i || b.meter) out += "T" + n + unit;
    if (whole) out += (b.ending ? "N" + b.ending : "") + (b.segno ? "S" : "") + (b.coda === "before" ? "Q" : "");
    cells.forEach((c, k) => { out += c ? (k && cells[k-1] ? "," : "") + chord(c) : " "; });
    if (whole) out += (b.coda === "after" ? "Q" : "") + b.texts.map(t => "<" + t.replace(/[<>=]/g, "") + ">").join("");
    joined = end || !next || !!next.section || whole && next.left === "repeat";
    out += end ? "}" : !next ? "Z" : joined ? "]" : "";
  });
  if (used > 192) throw Error("iReal Pro 一份谱最多 192 格，请在谱面选一段再发送");
  const plain = s => String(s || "").replace(/[=\p{Cc}]/gu, " ").slice(0, 100).trim();
  return "irealbook://" + encodeURIComponent([(plain(title) || "Komo") + (whole ? "" : " (" + from + "-" + to + ")"), plain(composer), style, key, "n", out].join("="));
}

export function chartLink(song, range, key, style) {
  const s = song?.score;
  if (!s?.chords.length) throw Error("这份资料没有和弦");
  const meter = s.beatsPerBar;
  if (![3,4].includes(meter)) throw Error("目前只支持 3/4 和 4/4 拍的片段");
  const last = Math.floor((s.beats.length - 1 - s.firstBeat) / meter) + 1;
  const { from, to } = range ?? { from: 1, to: last };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || from > to || to > last)
    throw Error("请从第 1 小节起选择有效范围");
  if (to - from >= 48) throw Error("请在谱面选择最多 48 小节再发送");
  check(key, style);
  const start = s.firstBeat + (from-1)*meter, end = start + (to-from+1)*meter;
  const events = new Map();
  let carry;
  for (const c of s.chords) {
    if (c.beat < start) carry = c.name;
    else if (c.beat < end) {
      if (!Number.isInteger(c.beat-start)) throw Error("选区有非整拍换和弦，暂不支持精确导出。请另选片段。");
      events.set(c.beat, c.name);
    }
  }
  if (!events.has(start) && carry) events.set(start, carry);
  if (!events.size) throw Error("选区没有和弦");
  if (!events.has(start)) events.set(start, "N.C.");
  const bars = [];
  for (let i = start; i < end; i += meter) {
    let bar = "";
    for (let j = 0; j < meter; j++) {
      const current = events.get(i+j);
      if (current && j && events.has(i+j-1)) bar += ",";
      bar += current ? chord(current) : " ";
    }
    bars.push(bar);
  }
  const title = song.title.replace(/[=\p{Cc}]/gu," ").slice(0,100).trim() || "Komo";
  const chart = "T" + meter + "4[" + bars.join("|") + "Z";
  return "irealbook://" + encodeURIComponent([title + " (" + from + "-" + to + ")", "", style, key, "n", chart].join("="));
}
