// 边写边排版的 Markdown 编辑框。每行一个 div，排版只换 class 和高亮，不改文字，
// 所以输入法、撤销和光标都由浏览器自己管，存下来的永远是原文。
const LIST = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/;

/** 每行的样式名；代码块和开头的 frontmatter 要看上下文 */
export function lineClasses(lines) {
  let fence = false, front = lines[0] === "---" && lines.indexOf("---", 1) > 0;
  return lines.map((line, i) => {
    if (front) { if (i && line === "---") front = false; return "l-front"; }
    if (/^\s*```/.test(line)) { fence = !fence; return "l-code"; }
    if (fence) return "l-code";
    const head = /^(#{1,6})(?:\s|$)/.exec(line);
    if (head) return "l-h l-h" + head[1].length;
    if (/^\s*>/.test(line)) return "l-quote";
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return "l-rule";
    return LIST.test(line) ? "l-list" : "";
  });
}

/** 行内要高亮的区间：[类型, 起, 止] */
export function lineMarks(line, cls) {
  if (cls === "l-code" || cls === "l-front") return [];
  const out = [], lead = cls.startsWith("l-h ") ? /^#+/ : cls === "l-quote" ? /^\s*>/ : cls === "l-list" ? /^\s*(?:[-*+]|\d+[.)])/ : undefined;
  const mark = lead?.exec(line);
  if (mark) out.push(["mark", 0, mark[0].length]);
  for (const m of line.matchAll(/(`)[^`]+`|(\*\*)[^*]+\*\*|(~~)[^~]+~~|(\[\[)[^\]\n]+\]\]|(\[)[^\]\n]+\]\([^)\n]+\)|(?<![*\\\w])(\*)[^*\s](?:[^*\n]*[^*\s])?\*(?![*\w])/g)) {
    const [a, b] = [m.index, m.index + m[0].length], tick = m[1] || m[2] || m[3] || m[6];
    if (tick) {
      out.push(["mark", a, a + tick.length], ["mark", b - tick.length, b], [m[1] ? "code" : m[2] ? "strong" : m[3] ? "gone" : "em", a + tick.length, b - tick.length]);
    } else {
      const open = m[4] ? 2 : 1, close = m[4] ? b - 2 : a + m[0].indexOf("](");
      out.push(["mark", a, a + open], ["link", a + open, close], ["mark", close, b]);
    }
  }
  return out;
}

/** 回车后下一行的开头；空的列表项返回 ""，表示结束列表 */
export function nextPrefix(line) {
  const m = LIST.exec(line);
  if (!m) return;
  if (m[0].length === line.length) return "";
  const n = parseInt(m[2]);
  return m[1] + (Number.isNaN(n) ? m[2] : n + 1 + m[2].at(-1)) + m[3] + (m[4] ? "[ ] " : "");
}

export function createEditor(root, changed) {
  root.contentEditable = "true";
  const isLine = n => n.nodeName === "DIV" && [...n.childNodes].every(c => c.nodeType === 3 || (c.nodeName === "BR" && n.childNodes.length === 1));
  // 粘贴或浏览器合并行后可能多出嵌套，按显示的换行摊平
  function flat(node) {
    let text = "", open = false;
    const walk = n => {
      if (n.nodeType === 3) { if (open) { text += "\n"; open = false; } text += n.data; return; }
      if (n.nodeName === "BR") { if (open) text += "\n"; open = true; return; }
      const block = n !== node && /^(DIV|P|LI|H\d|PRE|BLOCKQUOTE)$/.test(n.nodeName);
      const before = text.length;
      if (block && (n.previousSibling || open)) { if (open) text += "\n"; open = true; }
      for (const c of n.childNodes) walk(c);
      if (block && text.length > before) open = !!n.nextSibling;
    };
    walk(node);
    return text;
  }
  const value = () => [...root.children].map(n => n.textContent).join("\n");
  function line(text) {
    const div = document.createElement("div");
    div.append(text || document.createElement("br"));
    return div;
  }
  function set(text) {
    root.replaceChildren(...text.split("\n").map(line));
    decorate();
  }
  /** DOM 位置和文字下标互转 */
  function offset(node, at) {
    if (node === root) return [...root.children].slice(0, at).reduce((n, d) => n + d.textContent.length + 1, 0);
    let row = node; while (row.parentNode !== root) row = row.parentNode;
    const range = document.createRange();
    range.setStart(row, 0); range.setEnd(node, at);
    let n = range.toString().length;
    for (let p = row.previousElementSibling; p; p = p.previousElementSibling) n += p.textContent.length + 1;
    return n;
  }
  function selection() {
    const s = getSelection();
    if (!s.rangeCount || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return;
    const a = offset(s.anchorNode, s.anchorOffset), b = offset(s.focusNode, s.focusOffset), size = value().length;
    return [Math.min(a, b, size), Math.min(Math.max(a, b), size)];
  }
  function point(at) {
    let row = root.firstElementChild;
    while (row.nextElementSibling && at > row.textContent.length) { at -= row.textContent.length + 1; row = row.nextElementSibling; }
    for (const c of row.childNodes) if (c.nodeType === 3) { if (at <= c.length) return [c, at]; at -= c.length; }
    return [row, 0];
  }
  function select(a, b = a) { getSelection().setBaseAndExtent(...point(a), ...point(b)); }
  function tidy() {
    if (root.firstChild && [...root.childNodes].every(isLine)) return;
    const s = getSelection(), tag = "\uE000";
    let marker;
    if (s.rangeCount && root.contains(s.focusNode)) {
      const range = document.createRange();
      range.setStart(s.focusNode, s.focusOffset);
      marker = document.createTextNode(tag);
      range.insertNode(marker);
    }
    const text = flat(root), at = marker ? text.lastIndexOf(tag) : -1;
    set(at < 0 ? text : text.slice(0, at) + text.slice(at + 1));
    if (at >= 0) select(at);
  }
  function decorate() {
    const rows = [...root.children], lines = rows.map(r => r.textContent), classes = lineClasses(lines);
    root.classList.toggle("empty", lines.length < 2 && !lines[0]);
    const found = { mark: [], strong: [], em: [], code: [], gone: [], link: [] };
    rows.forEach((row, i) => {
      if (row.className !== classes[i]) row.className = classes[i];
      const node = row.firstChild;
      if (row.childNodes.length > 1) row.normalize();
      if (node?.nodeType === 3) for (const [kind, a, b] of lineMarks(lines[i], classes[i])) {
        const range = new StaticRange({ startContainer: row.firstChild, startOffset: a, endContainer: row.firstChild, endOffset: b });
        found[kind].push(range);
      }
    });
    for (const [kind, ranges] of Object.entries(found)) CSS.highlights.set("note-" + kind, new Highlight(...ranges));
  }
  function insert(text) {
    root.focus();
    if (!selection()) select(value().length);
    document.execCommand("insertText", false, text);
  }
  let composing = false;
  function input() {
    if (composing) return;
    tidy(); decorate(); changed();
  }
  root.addEventListener("compositionstart", () => { composing = true; });
  root.addEventListener("compositionend", () => { composing = false; input(); });
  root.addEventListener("input", input);
  // 只收纯文字，网页上的格式不带进来；加粗这类快捷键写成 Markdown
  root.addEventListener("paste", e => { e.preventDefault(); insert(e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n")); });
  root.addEventListener("drop", e => e.preventDefault());
  root.addEventListener("beforeinput", e => {
    if (!e.inputType.startsWith("format")) return;
    e.preventDefault();
    if (e.inputType !== "formatBold") return;
    const [a, b] = selection() ?? [0, 0];
    if (a === b) return;
    insert("**" + value().slice(a, b) + "**");
  });
  root.addEventListener("keydown", e => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.metaKey || e.ctrlKey) return;
    const range = selection();
    if (!range || range[0] !== range[1]) return;
    const text = value(), start = text.lastIndexOf("\n", range[0] - 1) + 1, end = text.indexOf("\n", range[0]);
    const row = text.slice(start, end < 0 ? undefined : end);
    if (range[0] !== start + row.length || /l-(code|front)/.test(lineClasses(text.split("\n"))[text.slice(0, start).split("\n").length - 1])) return;
    const prefix = nextPrefix(row);
    if (prefix === undefined) return;
    e.preventDefault();
    if (!prefix) { select(start, start + row.length); document.execCommand("delete"); }
    else { document.execCommand("insertParagraph"); document.execCommand("insertText", false, prefix); }
  });
  set("");
  return {
    get value() { return value(); }, set value(text) { set(text); },
    selected() { const s = selection(); return s ? value().slice(...s) : ""; },
    insert, focus: () => root.focus(),
  };
}
