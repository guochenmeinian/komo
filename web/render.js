// 对话里的内容怎么画，桌面和网页共用：Markdown（含表格、嵌套列表、图片）、CSV、图表、Komo 自己的展示工具。
// 模型写的东西一律先转义再加标签，不会变成真的 HTML；样式在 render.css。

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ── Markdown ───────────────────────────────────────────────────

function inline(source) {
  return String(source).split(/(`[^`]+`)/).map((part, i) => {
    if (i % 2) return `<code>${esc(part.slice(1, -1))}</code>`;
    return esc(part)
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) => /^https?:/i.test(src)
        ? `<a href="${src}" target="_blank" rel="noopener">${alt || "图片"}</a>`
        : `<span class="md-image" data-src="${src}" data-alt="${alt}">${alt || src}</span>`)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s（(：:])(https?:\/\/[^\s<>（）)，。；]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*\\\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![*\w])/g, "$1<em>$2</em>")
      .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  }).join("");
}

const FENCE = /^\s*```/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)/;
const width = (s) => s.replace(/\t/g, "    ").length;

/** 一行表格切成格子；\| 是格子里的竖线 */
export function cells(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}
const isRule = (line) => line !== undefined && line.includes("-") && line.includes("|") && cells(line).every((c) => /^:?-+:?$/.test(c));

export function md(src) {
  const lines = String(src).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  const fence = () => {
    const code = [];
    while (++i < lines.length && !FENCE.test(lines[i])) code.push(lines[i]);
    i++;
    return `<pre><code>${esc(code.join("\n"))}</code></pre>`;
  };

  const table = () => {
    const head = cells(lines[i]), align = cells(lines[i + 1]).map((c) => (/^:.*:$/.test(c) ? "center" : c.endsWith(":") ? "right" : ""));
    const row = (tag, list) => `<tr>${head.map((_, n) => `<${tag}${align[n] ? ` class="${align[n]}"` : ""}>${inline(list[n] ?? "").replace(/&lt;br\s*\/?&gt;/gi, "<br>")}</${tag}>`).join("")}</tr>`;
    const body = [];
    for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) body.push(row("td", cells(lines[i])));
    return `<div class="tbl"><table><thead>${row("th", head)}</thead><tbody>${body.join("")}</tbody></table></div>`;
  };

  /** 一层列表；缩进更深的项是上一项的子列表，编号按原文从几开始 */
  const list = () => {
    const first = ITEM.exec(lines[i]), base = width(first[1]), ordered = /\d/.test(first[2]);
    const items = [];
    while (i < lines.length) {
      const line = lines[i], m = ITEM.exec(line);
      if (!line.trim()) {
        let next = i + 1;
        while (next < lines.length && !lines[next].trim()) next++;
        const after = lines[next] === undefined ? null : ITEM.exec(lines[next]);
        if (after ? width(after[1]) < base || (width(after[1]) === base && /\d/.test(after[2]) !== ordered) : width(/^\s*/.exec(lines[next] ?? "")[0]) <= base) break;
        i = next;
      } else if (m) {
        const depth = width(m[1]);
        if (depth < base) break;
        if (depth > base + 1 && items.length) items[items.length - 1] += list();
        else if (/\d/.test(m[2]) !== ordered) break;
        else { items.push(inline(m[3])); i++; }
      } else if (width(/^\s*/.exec(line)[0]) > base) {
        if (FENCE.test(line)) items[items.length - 1] += fence();
        else { items[items.length - 1] += `<br>${inline(line.trim())}`; i++; }
      } else break;
    }
    const start = ordered ? parseInt(first[2], 10) : 1;
    const tag = ordered ? "ol" : "ul";
    return `<${tag}${start !== 1 ? ` start="${start}"` : ""}>${items.map((x) => `<li>${x}</li>`).join("")}</${tag}>`;
  };

  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (FENCE.test(l)) out.push(fence());
    else if (l.includes("|") && isRule(lines[i + 1])) out.push(table());
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push("<hr>"); i++; }
    else if (ITEM.test(l)) out.push(list());
    else if ((m = /^(#{1,6})\s+(.*)/.exec(l))) { const n = Math.min(3, m[1].length); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; }
    else if (/^>/.test(l)) {
      const quote = [];
      while (i < lines.length && /^>/.test(lines[i])) quote.push(inline(lines[i++].replace(/^>\s?/, "")));
      out.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
    } else { if (l.trim()) out.push(`<p>${inline(l)}</p>`); i++; }
  }
  return out.join("");
}

// ── 表格：点表头排序，复制成 CSV ─────────────────────────────────

const csvCell = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** 1,234.5、€12、38% 都按数字排；别的按文字 */
export const sortValue = (s) => {
  const t = String(s).replace(/[\s,$€£¥￥%]/g, "");
  return t !== "" && Number.isFinite(Number(t)) ? Number(t) : null;
};
export function compareCells(a, b) {
  const x = sortValue(a), y = sortValue(b);
  if (x !== null && y !== null) return x - y;
  if (x !== null || y !== null) return x !== null ? -1 : 1;
  return String(a).localeCompare(String(b), "zh-CN");
}

function wireTable(box) {
  const table = box.querySelector("table"), body = table.tBodies[0];
  const rows = [...body.rows];
  const text = (row) => [...row.cells].map((c) => c.textContent.trim());
  if (rows.length > 1) [...table.tHead.rows[0].cells].forEach((th, n) => {
    const button = make("button", "th-sort");
    button.type = "button";
    button.title = "点一下排序";
    button.append(...th.childNodes);
    th.append(button);
    button.onclick = () => {
      const next = { none: "ascending", ascending: "descending", descending: "none" }[th.ariaSort || "none"];
      for (const other of th.parentNode.cells) other.ariaSort = "none";
      th.ariaSort = next;
      const sorted = next === "none" ? rows : [...rows].sort((a, b) => (next === "ascending" ? 1 : -1) * compareCells(a.cells[n].textContent, b.cells[n].textContent));
      body.replaceChildren(...sorted);
    };
  });
  const copy = make("button", "tbl-copy", "复制表格");
  copy.type = "button";
  copy.onclick = async () => {
    const csv = [text(table.tHead.rows[0]), ...[...body.rows].map(text)].map((r) => r.map(csvCell).join(",")).join("\n");
    try { await navigator.clipboard.writeText(csv); copy.textContent = "已复制"; } catch { copy.textContent = "复制失败"; }
    setTimeout(() => { copy.textContent = "复制表格"; }, 1500);
  };
  box.append(copy);
}

export function parseCsv(text, separator = ",") {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = String(text).replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === separator) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ""));
}

/** 第一行当表头；多的行不画，写明一共多少行 */
export function tableOf(rows, limit = 50) {
  const [head = [], ...body] = rows;
  const box = make("div", "tbl"), table = make("table");
  const line = (tag, values) => { const tr = make("tr"); head.forEach((_, n) => tr.append(make(tag, sortValue((tag === "td" ? values : body[0] ?? [])[n] ?? "") !== null ? "right" : "", values[n] ?? ""))); return tr; };
  const thead = make("thead"), tbody = make("tbody");
  thead.append(line("th", head));
  tbody.append(...body.slice(0, limit).map((r) => line("td", r)));
  table.append(thead, tbody);
  box.append(table);
  wireTable(box);
  if (body.length > limit) box.append(make("p", "tbl-note", `显示前 ${limit} 行，共 ${body.length} 行`));
  return box;
}

// ── 图表：模型只给数据，这里负责画 ────────────────────────────────

const NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
const num = (v) => v.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

/** 好读的刻度：1、2、5 乘以 10 的幂，一定含 0 */
export function ticks(min, max, count = 4) {
  const low = Math.min(0, min), high = Math.max(0, max) || (low ? 0 : 1);
  const raw = (high - low) / count, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= raw - power * 1e-9);
  const out = [];
  for (let n = Math.floor(low / step + 1e-9); n <= Math.ceil(high / step - 1e-9); n++) out.push(Number((n * step).toPrecision(12)));
  return out;
}

export function chartNode(spec) {
  const { type, title, labels, unit = "" } = spec;
  const series = spec.series.map((s) => ({ name: s.name, values: labels.map((_, i) => (typeof s.values[i] === "number" ? s.values[i] : null)) }));
  const fig = make("figure", "chart");
  if (title) fig.append(make("figcaption", "chart-title", unit ? `${title}（${unit}）` : title));
  if (series.length > 1) {
    const legend = make("div", "chart-legend");
    series.forEach((s, n) => { const key = make("span"); key.append(make("i", `c${n}`), s.name); legend.append(key); });
    fig.append(legend);
  }
  const plot = make("div", "chart-plot"), tip = make("div", "chart-tip");
  tip.hidden = true;
  const show = (i, x, y) => {
    tip.replaceChildren(make("b", null, labels[i]), ...series.map((s, n) => {
      const row = make("span");
      row.append(make("i", `c${n}`), ...(series.length > 1 ? [`${s.name} `] : []), s.values[i] === null ? "没有数据" : `${num(s.values[i])}${unit}`);
      return row;
    }));
    tip.hidden = false;
    tip.style.left = `${x}%`; tip.style.top = `${y}%`;
    tip.dataset.side = x > 60 ? "left" : "right";
  };
  plot.append(type === "bar-horizontal" ? horizontal(labels, series[0], show) : upright(type, labels, series, show), tip);
  plot.onpointerleave = () => { tip.hidden = true; };
  fig.append(plot);

  // 同一份数据的表格：看不清颜色、要精确数字时用
  const data = make("details", "chart-data");
  data.append(make("summary", null, "查看数据"));
  data.addEventListener("toggle", () => { if (data.open && data.childElementCount === 1) data.append(tableOf([["", ...series.map((s) => s.name)], ...labels.map((l, i) => [l, ...series.map((s) => (s.values[i] === null ? "" : num(s.values[i])))])], 200)); });
  fig.append(data);
  return fig;
}

function upright(type, labels, series, show) {
  const W = 640, H = 260, left = 56, right = 24, top = 16, bottom = 30;
  const values = series.flatMap((s) => s.values).filter((v) => v !== null);
  const scale = ticks(Math.min(...values), Math.max(...values));
  const low = scale[0], high = scale.at(-1);
  const y = (v) => top + (H - top - bottom) * (1 - (v - low) / (high - low || 1));
  const band = (W - left - right) / labels.length, x = (i) => left + band * (i + 0.5);
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${type === "line" ? "折线图" : "柱状图"}：${series.map((s) => s.name).join("、")}` });
  for (const t of scale) {
    root.append(svg("line", { class: t === 0 ? "axis" : "grid", x1: left, x2: W - right, y1: y(t), y2: y(t) }));
    root.append(svg("text", { x: left - 8, y: y(t) + 4, "text-anchor": "end" }, num(t)));
  }
  const longest = Math.max(...labels.map(textWidth));
  const every = Math.max(1, Math.ceil(Math.min(longest, 90) / band));
  labels.forEach((l, i) => { if (i % every === 0) root.append(svg("text", { x: x(i), y: H - 10, "text-anchor": "middle" }, fit(l, Math.max(90, band * every - 8)))); });

  const cursor = svg("line", { class: "cursor", y1: top, y2: H - bottom, visibility: "hidden" });
  root.append(cursor);
  if (type === "line") series.forEach((s, n) => {
    let path = "", pen = "M";
    s.values.forEach((v, i) => { if (v === null) { pen = "M"; return; } path += `${pen}${x(i)} ${y(v)}`; pen = "L"; });
    root.append(svg("path", { class: `line c${n}`, d: path }));
    const last = s.values.findLastIndex((v) => v !== null);
    s.values.forEach((v, i) => { if (v !== null && (i === last || labels.length <= 12)) root.append(svg("circle", { class: `dot c${n}`, cx: x(i), cy: y(v), r: 4 })); });
    if (series.length === 1 && last >= 0) root.append(svg("text", { class: "value", x: Math.min(x(last), W - 20), y: y(s.values[last]) - 10, "text-anchor": "middle" }, num(s.values[last])));
  });
  else {
    const gap = 2, w = Math.min(24, (band * 0.72 - gap * (series.length - 1)) / series.length), group = w * series.length + gap * (series.length - 1);
    series.forEach((s, n) => s.values.forEach((v, i) => {
      if (v === null) return;
      const x0 = x(i) - group / 2 + n * (w + gap), from = y(0), to = y(v), r = Math.min(4, w / 2, Math.abs(to - from)), d = v < 0 ? -1 : 1;
      root.append(svg("path", { class: `bar c${n}`, d: `M${x0} ${from}V${to + d * r}Q${x0} ${to} ${x0 + r} ${to}H${x0 + w - r}Q${x0 + w} ${to} ${x0 + w} ${to + d * r}V${from}Z` }));
      if (series.length === 1 && labels.length <= 12) root.append(svg("text", { class: "value", x: x(i), y: v < 0 ? to + 14 : to - 6, "text-anchor": "middle" }, num(v)));
    }));
  }
  // 每个类别一整条都能悬停，不用对准那个点
  labels.forEach((_, i) => {
    const hit = svg("rect", { class: "hit", x: left + band * i, y: top, width: band, height: H - top - bottom });
    hit.onpointerenter = () => {
      cursor.setAttribute("x1", x(i)); cursor.setAttribute("x2", x(i)); cursor.setAttribute("visibility", type === "line" ? "visible" : "hidden");
      show(i, (x(i) / W) * 100, (top / H) * 100);
    };
    root.append(hit);
  });
  root.onpointerleave = () => cursor.setAttribute("visibility", "hidden");
  return root;
}

/** 一个字大约多宽：中文 12，别的 7 */
const textWidth = (s) => [...s].reduce((n, c) => n + (c.codePointAt(0) > 0x2e80 ? 12 : 7), 0);
function fit(s, max) {
  if (textWidth(s) <= max) return s;
  let out = "";
  for (const c of s) { if (textWidth(out + c) > max - 8) break; out += c; }
  return out + "…";
}

/** 名字长的排名：横着画，名字在左边写全 */
function horizontal(labels, { name, values }, show) {
  const W = 640, row = 30, left = Math.min(250, Math.max(60, ...labels.map((l) => textWidth(l) + 14))), right = 70, H = labels.length * row + 8;
  const low = Math.min(0, ...values.map((v) => v ?? 0)), high = Math.max(0, ...values.map((v) => v ?? 0));
  const x = (v) => left + (W - left - right) * ((v - low) / (high - low || 1));
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `条形图：${name}` });
  labels.forEach((l, i) => {
    const cy = 4 + row * (i + 0.5), v = values[i];
    root.append(svg("text", { x: left - 10, y: cy + 4, "text-anchor": "end" }, fit(l, left - 14)));
    if (v !== null) {
      const from = x(0), to = x(v), r = Math.min(4, Math.abs(to - from)), d = v < 0 ? -1 : 1, h = 18, y = cy - h / 2;
      root.append(svg("path", { class: "bar c0", d: `M${from} ${y}H${to - d * r}Q${to} ${y} ${to} ${y + r}V${y + h - r}Q${to} ${y + h} ${to - d * r} ${y + h}H${from}Z` }));
      root.append(svg("text", { class: "value", x: Math.max(from, to) + 8, y: cy + 4 }, num(v)));
    }
    const hit = svg("rect", { class: "hit", x: 0, y: 4 + row * i, width: W, height: row });
    hit.onpointerenter = () => show(i, (x(Math.max(0, v ?? 0)) / W) * 100, ((4 + row * i) / H) * 100);
    root.append(hit);
  });
  root.append(svg("line", { class: "axis", x1: x(0), x2: x(0), y1: 0, y2: H }));
  return root;
}

// ── 展示工具 ──────────────────────────────────────────────────

const SHOW = { show_chart: "chart", show_file: "file" };
/** 三个引擎给同一个 Komo 工具起的名字不一样：show_file、komo_native__codex__komo_show_file、komo_native__claude__mcp__komo__show_file */
export function shown(name, args) {
  const found = /(?:^|_)(show_chart|show_file)$/.exec(String(name));
  if (!found) return null;
  const input = args?.arguments && typeof args.arguments === "object" ? args.arguments : args ?? {};
  const kind = SHOW[found[1]];
  if (kind === "chart" && !(Array.isArray(input.labels) && input.labels.length && Array.isArray(input.series) && input.series.length)) return null;
  if (kind === "file" && typeof input.path !== "string") return null;
  return { kind, input };
}

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;
/** 换算成工作目录里的相对路径；在外面的返回 null */
export function inRoot(path, root) {
  let p = String(path).replaceAll("\\", "/");
  const base = String(root ?? "").replaceAll("\\", "/").replace(/\/$/, "") + "/";
  if (p.startsWith(base)) p = p.slice(base.length);
  p = p.replace(/^(\.\/)+/, "");
  return !p || /^(\/|~|[a-z]+:)/i.test(p) || p.split("/").some((part) => part === "..") ? null : p;
}

/**
 * 对话里的一个文件：图片直接画，CSV 画成表，别的是一张能点开的卡片。
 * host: { read(path) → {type, base64|text|url}, open(path), thumbnail?(path) → 图片地址, icon(name) }
 */
export function fileCard(path, caption, host) {
  const card = make("div", "file-card");
  card.dataset.path = path;
  const bar = make("button", "file-result");
  bar.type = "button";
  bar.append(host.icon("file", 17), make("span", null, caption ? `${caption} · ${path}` : path), host.icon("chevron-right", 14));
  bar.setAttribute("aria-label", `打开文件 ${path}`);
  bar.onclick = () => host.open(path);
  card.append(bar);
  const fill = async () => {
    if (PICTURE.test(path)) {
      const image = make("img");
      image.alt = caption || path;
      image.src = source(await host.read(path));
      const zoom = make("button", "file-image");
      zoom.type = "button";
      zoom.onclick = () => host.open(path);
      zoom.append(image);
      card.prepend(zoom);
    } else if (/\.(csv|tsv)$/i.test(path)) {
      const { text } = await host.read(path);
      if (text) card.prepend(tableOf(parseCsv(text, /\.tsv$/i.test(path) ? "\t" : ","), 20));
    } else if (host.thumbnail && /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key)$/i.test(path)) {
      const url = await host.thumbnail(path);
      if (!url) return;
      const image = make("img", "file-thumb");
      image.alt = "";
      image.src = url;
      bar.prepend(image);
      bar.classList.add("with-thumb");
    }
  };
  fill().catch((error) => card.append(make("p", "tbl-note", `预览失败：${error.message}`)));
  return card;
}
const source = (file) => file.url ?? `data:${file.type};base64,${file.base64}`;

/** innerHTML 放好之后调一次：表格能排序，图片读出来 */
export function hydrate(node, host) {
  node.querySelectorAll(".tbl").forEach((box) => { if (!box.querySelector(".tbl-copy")) wireTable(box); });
  node.querySelectorAll(".md-image").forEach((span) => {
    const path = inRoot(decode(span.dataset.src), host.root());
    if (!path || !PICTURE.test(path)) return;
    host.read(path).then((file) => {
      const image = make("img", "md-img");
      image.alt = span.dataset.alt || path;
      image.src = source(file);
      span.replaceWith(image);
    }, () => {});
  });
}
const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
