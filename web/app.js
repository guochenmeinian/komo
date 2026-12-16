import { renderOutbox, submitOnce, approvalTarget, producedFiles, sessionStatus, toolLabel, workspaceFile } from "./activity.js";

// komo 界面：SSE 收事件，fetch 发操作。布局照 OpenMausBot：左边会话侧栏，中间对话（气泡、收起的工具步骤胶囊、
// 输入框上方的权限确认），右边"komo 的电脑"（屏幕 / 定时 / 记忆 / 文件 / 工具）。在 Electron 窗口里和浏览器里是同一份。
"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));
const hhmm = (d = new Date()) => d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const stamp = (t) => {
  const d = new Date(t), now = new Date();
  return d.toDateString() === now.toDateString() ? hhmm(d) : d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

// ── 图标：lucide 的路径（ISC 许可），线宽 1.9 ───────────────────
const ICONS = {
  "arrow-up": '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  "square-pen": '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  "calendar-clock": '<path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><path d="M17.5 17.5 16 16.3V14"/><circle cx="16" cy="16" r="6"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>',
  folder: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  "chevron-right": '<path d="m9 18 6-6-6-6"/>',
  "chevron-left": '<path d="m15 18-6-6 6-6"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  circle: '<circle cx="12" cy="12" r="9"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-.94c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  activity: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  fold: '<path d="M12 22v-6"/><path d="M12 8V2"/><path d="M4 12H2"/><path d="M10 12H8"/><path d="M16 12h-2"/><path d="M22 12h-2"/><path d="m15 19-3-3-3 3"/><path d="m15 5-3 3-3-3"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  rail: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  plusc: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/>',
  minusc: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  merge: '<path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/>',
};
function icon(name, size = 16, cls = "") {
  const ns = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(ns, "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size); s.setAttribute("height", size);
  s.setAttribute("class", `ic ${cls}`.trim()); s.setAttribute("aria-hidden", "true");
  s.innerHTML = ICONS[name] || "";
  return s;
}
/** 页面里写的 <i data-icon="x" data-size="16"> 换成 svg */
function hydrateIcons(root = document) {
  root.querySelectorAll("i[data-icon]").forEach((i) => {
    const s = icon(i.dataset.icon, Number(i.dataset.size) || 16, i.className);
    i.replaceWith(s);
  });
}
hydrateIcons();

let S = null;            // 最近一份 snapshot
let sessionShown = null; // 对话区现在显示的会话
const steps = [];        // 这个会话里所有工具调用 {id, name, args, ok, output, running, node, run}
let current = -1, follow = true;
let turn = null;         // 正在进行的一轮 {textNode, raw, run, started}
let lastRun = null;      // 最近一个步骤胶囊；中间夹了文字就开新的
const queuedBubbles = [];
const drafts = new Map();
let needsHistory = false;

// ── 小工具 ─────────────────────────────────────────────────────

/** 很小的 markdown：代码块、标题、列表、引用、行内代码、粗体、链接；先转义再加标签 */
function md(src) {
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  const lines = src.split("\n");
  let list = null;
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("```")) {
      closeList();
      const code = [];
      while (++i < lines.length && !lines[i].startsWith("```")) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    let m;
    if ((m = /^(#{1,3})\s+(.*)/.exec(l))) { closeList(); out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); continue; }
    if ((m = /^\s*[-*]\s+(.*)/.exec(l)) || (m = /^\s*\d+[.)]\s+(.*)/.exec(l))) {
      const kind = /^\s*\d/.test(l) ? "ol" : "ul";
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[1])}</li>`);
      continue;
    }
    closeList();
    if ((m = /^>\s?(.*)/.exec(l))) { out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  closeList();
  return out.join("");
}
const structured = (src) => /^(#{1,3}\s|\s*[-*]\s|\s*\d+[.)]\s|```)/m.test(src);

const rel = (v) => (S && typeof v === "string" && v.startsWith(S.root) ? v.slice(S.root.length).replace(/^\//, "") || "." : v);

const client = crypto.randomUUID();
async function api(path, body = {}) {
  const origin = S?.session.id;
  const r = await fetch(`${path}?client=${client}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const message = j.error || String(r.status);
    if (origin === S?.session.id) sys("err", "alert", message);
    throw new Error(message);
  }
  return j;
}

// ── 对话区 ─────────────────────────────────────────────────────

const log = $("log");
const scroller = $("scroller");
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
const scrollDown = () => { scroller.scrollTop = scroller.scrollHeight; };
let presence = null; // "思考中"那一行，始终在最后

function append(node) {
  const stick = nearBottom();
  const queued = !node.classList.contains("queued") && queuedBubbles[0];
  const before = queued || presence;
  if (before?.parentNode === log) log.insertBefore(node, before);
  else log.appendChild(node);
  if (stick) scrollDown();
  return node;
}
function setEmpty() { $("chat").classList.toggle("empty", !log.querySelector(".msg, .run, .sys, details")); }

/** 系统行：定时任务、记忆、折叠、错误 */
function sys(cls, ic, text) {
  const d = el("div", `sys ${cls}`);
  d.append(icon(ic, 13), el("span", null, text));
  lastRun = null;
  append(d); setEmpty();
  return d;
}



function userBubble(text, queued, when) {
  const row = el("div", `msg me${queued ? " queued" : ""}`);
  const w = el("span", "when");
  if (queued) w.append(icon("clock", 12), "排队中"); else if (when) w.textContent = when;
  row.append(w, el("div", "bubble", text));
  const prev = log.lastElementChild === presence ? presence?.previousElementSibling : log.lastElementChild;
  if (prev && prev.classList.contains("me")) row.classList.add("same");
  lastRun = null;
  append(row);
  setEmpty();
  return row;
}
function settleQueued(row) {
  row.classList.remove("queued");
  const w = row.querySelector(".when"); w.textContent = hhmm();
}

function botBubble(text, when) {
  const row = el("div", "msg bot");
  const b = el("div", "bubble md");
  if (text != null) { b.innerHTML = md(text); b.classList.toggle("structured", structured(text)); }
  row.append(b, el("span", "when", when || ""));
  const prev = log.lastElementChild === presence ? presence?.previousElementSibling : log.lastElementChild;
  if (prev && prev.classList.contains("bot")) row.classList.add("same");
  lastRun = null;
  append(row); setEmpty();
  return row;
}

// 工具步骤胶囊 ────────────────
function runGroup() {
  if (lastRun) return lastRun;
  const group = el("div", "run");
  const button = el("button", "run-pill");
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  const list = el("div", "run-steps");
  list.hidden = true;
  group.append(button, list);
  group._steps = [];
  group._pill = button;
  group._list = list;
  button.onclick = () => {
    list.hidden = !list.hidden;
    group.classList.toggle("open", !list.hidden);
    button.setAttribute("aria-expanded", String(!list.hidden));
  };
  lastRun = group;
  append(group);
  setEmpty();
  return group;
}

function paintRun(group) {
  const activity = group._steps;
  const active = activity.find((step) => step.running);
  const failed = activity.filter((step) => !step.running && !step.ok && step.phase !== "denied").length;
  const awaiting = active?.phase === "approval";
  const single = activity.length === 1;
  const label = active ? stepStatus(active) + " · " + toolLabel(active.name, active.args)
    : single ? (failed ? "未完成 · " : activity[0].phase === "denied" ? "已拒绝 · " : "") + toolLabel(activity[0].name, activity[0].args)
    : failed ? `${activity.length} 项操作 · ${failed} 项未完成` : `${activity.length} 项操作`;
  const mark = active && !awaiting ? dots() : icon(awaiting ? "shield" : failed ? "x" : "check", 13, failed ? "bad" : active ? "" : "ok");
  group._pill.replaceChildren(mark, el("span", "sum", label), icon("chevron-right", 13, "chev"));
}

function dots() {
  const d = el("span", "dots");
  d.setAttribute("aria-hidden", "true");
  d.append(el("i"), el("i"), el("i"));
  return d;
}

function stepStatus(step) {
  if (step.phase === "denied") return "已拒绝";
  if (step.phase === "approval") return "等你确认";
  if (step.running) return step.phase === "running" ? "进行中" : "准备中";
  return step.ok ? "已完成" : "未完成";
}

function toolNode(step) {
  const group = runGroup();
  group._steps.push(step);
  step.run = group;
  step.node = el("details", "step");
  step.summary = el("summary", "step-summary");
  step.body = el("div", "step-body");
  step.node.append(step.summary, step.body);
  step.node.addEventListener("toggle", () => { if (step.node.open) paintTool(step); });
  group._list.append(step.node);
  paintTool(step);
}

function paintTool(step) {
  const active = step.running && step.phase !== "approval";
  const mark = active ? dots() : icon(step.phase === "approval" ? "shield" : step.ok ? "check" : "x", 13, step.running ? "" : step.ok ? "st-ok" : "st-bad");
  step.summary.replaceChildren(mark, el("span", "name", toolLabel(step.name, step.args)), el("span", "step-status", stepStatus(step)));
  if (step.node.open) {
    const inspector = el("button", "chip", "在工作面板查看");
    inspector.type = "button";
    inspector.onclick = () => { follow = false; openPanel("pc"); select(steps.indexOf(step)); };
    step.body.replaceChildren(el("div", "label", step.name), el("pre", "term", JSON.stringify(step.args ?? {}, null, 2)),
      el("div", "label", "输出"), el("pre", "term", step.running ? stepStatus(step) : step.output || "（空）"), inspector);
  }
  paintRun(step.run);
}

function showFile(step) {
  if (!step.ok) return;
  for (const path of producedFiles(step.name, step.args, S.root)) {
    const button = el("button", "file-result");
    button.type = "button";
    button.append(icon("file", 17), el("span", null, path), icon("chevron-right", 14));
    button.setAttribute("aria-label", `打开文件 ${path}`);
    button.onclick = () => { openPanel("files"); preview(path); };
    append(button);
  }
}

function statsLine(e) {
  const d = el("details", "turn-meta");
  const total = e.usage.input + e.usage.cacheRead;
  d.append(el("summary", null, "用量与追踪"));
  const more = el("span", "more");
  more.append(`${(e.ms / 1000).toFixed(1)} 秒 · 输入 ${fmtTokens(e.usage.input)} · 缓存 ${fmtTokens(e.usage.cacheRead)}${total ? ` (${Math.round((e.usage.cacheRead / total) * 100)}%)` : ""} · 输出 ${fmtTokens(e.usage.output)} · 上下文 ${fmtTokens(e.context)}/${fmtTokens(e.contextLimit)} · 追踪 `);
  if (S && S.traceBase) {
    const a = el("a", null, e.traceId.slice(0, 8));
    a.href = S.traceBase + e.traceId; a.target = "_blank"; a.rel = "noopener";
    more.appendChild(a);
  } else more.append(e.traceId.slice(0, 8));
  d.append(more);
  lastRun = null;
  return append(d);
}

// 权限确认：卡片放在输入框上方 ────────────────
function approvalCard(a) {
  const card = el("div", "ask-card");
  card.dataset.id = a.id;
  card.append(el("div", "t", "需要你确认"));
  const why = el("div", "why");
  why.append(icon("shield", 15), `${(S && S.riskLabels[a.risk]) || a.risk} · 模式 ${a.mode}`);
  card.append(why, el("div", "q", toolLabel(a.tool, a.args)));
  const target = approvalTarget(a.tool, a.args, S.root);
  if (target) card.append(el("code", "approval-target", target));
  const detail = el("details", "approval-detail");
  detail.append(el("summary", null, "查看正在申请的操作"), el("pre", "term", `${a.tool}\n${JSON.stringify(a.args ?? {}, null, 2)}`));
  card.appendChild(detail);
  const sessionId = S.session.id;
  const btns = el("div", "btns");
  for (const [ans, label, cls] of [["n", "拒绝", "quiet"], ["a", "本会话都允许", "secondary"], ["y", "允许一次", "primary"]]) {
    if (a.once && ans === "a") continue;
    const b = el("button", `btn ${cls}`, label);
    b.type = "button";
    b.onclick = () => api("/api/approve", { id: a.id, answer: ans, sessionId }).catch(() => {});
    btns.appendChild(b);
  }
  card.appendChild(btns);
  card._step = steps.findLast((step) => step.running && (a.itemId ? step.id === a.itemId : step.name === a.tool));
  $("pending").appendChild(card);
  scrollDown();
  return card;
}
function approvalDone(id, answer) {
  const card = $("pending").querySelector(`.ask-card[data-id="${id}"]`);
  const step = card?._step;
  if (step) {
    step.phase = answer === "n" ? "denied" : "preparing";
    paintTool(step);
  }
  card?.remove();
}

function memoryNote(m) {
  if (m.type === "added") sys("mem-add", "plusc", `${m.fact.topic ? `记到「${m.fact.topic}」` : "记住了"} ${m.fact.text}`);
  else if (m.type === "forgot") sys("mem-forget", "minusc", `${m.reason === "superseded" ? "更新了旧记忆" : "忘掉了"} ${m.fact.text}`);
}

/** 正在做事时的那一行：小头像 + 发光的一句话 */
function setActivity(text) {
  $("pillWork").hidden = !text;
  if (!text) { presence?.remove(); presence = null; return; }
  if (!presence) {
    presence = el("div", "presence");
    presence.append(el("span", "avatar sm"), el("span", "shimmer"));
    const stick = nearBottom();
    log.appendChild(presence);
    if (stick) scrollDown();
  }
  presence.lastChild.textContent = text;
}

/** 按会话历史重画对话区和步骤 */
function renderHistory() {
  log.textContent = "";
  $("pending").textContent = "";
  presence = null; lastRun = null;
  steps.length = 0; current = -1; turn = null; queuedBubbles.length = 0;
  for (const h of S.history) {
    if (h.role === "user") userBubble(h.text);
    else if (h.role === "task") sys("task", "zap", h.text.replace(/^\[scheduled task ([^,\]]+)[^\]]*\]\s*/, "定时任务 $1 · ").replace(/^\[assignment (\S+) from conversation [^\]]*\]\s*/, "委派 $1 · ").replace(/^\[assignment (\S+) (\w+)\]\s*/, "委派 $1 的结果（$2） · "));
    else if (h.role === "assistant") botBubble(h.text);
    else if (h.role === "summary") {
      const d = el("details", "summary");
      d.appendChild(el("summary", null, "更早的对话已折叠成摘要"));
      d.appendChild(el("pre", null, h.text));
      lastRun = null;
      append(d);
    } else if (h.role === "tool") {
      const s = { id: h.id, name: h.name, args: h.args, ok: h.ok, output: h.output, running: false };
      steps.push(s); toolNode(s); showFile(s);
    }
  }
  for (const event of S.live) onEvent(event, true);
  for (const a of S.approvals) {
    if (!$("pending").querySelector(`.ask-card[data-id="${a.id}"]`)) approvalCard(a);
  }
  setEmpty();
  select(steps.length - 1);
  scrollDown();
}

// ── 右侧：komo 的电脑 ──────────────────────────────────────────

const app = $("app");
const store = { get: (k, d) => localStorage.getItem(`komo.${k}`) ?? d, set: (k, v) => localStorage.setItem(`komo.${k}`, v) };
function setPanel(open) {
  app.classList.toggle("panel-closed", !open);
  $("screen").classList.toggle("on", open);
  store.set("panel", open ? "1" : "0");
}
function openPanel(tab) {
  if (innerWidth <= 760) setSide(false);
  setPanel(true);
  switchTab(tab);
}
function showConversation() {
  if (innerWidth <= 760) setSide(false);
  if (innerWidth <= 1180) setPanel(false);
}
setPanel(store.get("panel", "0") === "1");
function setSide(open) {
  app.classList.toggle("side-closed", !open);
  store.set("side", open ? "1" : "0");
  $("sideToggle").title = open ? "收起侧栏" : "展开侧栏";
}
setSide(store.get("side", innerWidth > 760 ? "1" : "0") === "1");

function select(i) {
  const prev = steps[current];
  current = i;
  if (prev) paintTool(prev);
  const s = steps[i];
  const scrub = $("scrub");
  scrub.max = String(Math.max(0, steps.length - 1));
  scrub.value = String(Math.max(0, i));
  $("stepNo").textContent = steps.length ? `${i + 1} / ${steps.length}` : "";
  $("live").classList.toggle("on", follow);
  const v = $("viewer");
  v.textContent = "";
  const live = steps.some((x) => x.running);
  $("screen").querySelector(".live-dot").hidden = !live;
  if (!s) {
    $("pcHead").textContent = "";
    const e = el("div", "empty-pane");
    e.append(el("b", null, "komo 的电脑"), "komo 用工具时，这里显示它在做什么：参数和完整输出。");
    v.appendChild(e);
    return;
  }
  paintTool(s);
  const tool = S && S.tools.find((t) => t.name === s.name);
  $("pcHead").innerHTML = `${s.running ? "正在使用" : "用过"} <b>${esc(s.name)}</b>`;
  const badges = el("div", "badges");
  badges.append(el("span", `badge ${s.running ? "" : s.ok ? "ok" : "bad"}`, stepStatus(s)));
  if (tool) badges.append(el("span", "badge", tool.source));
  v.appendChild(badges);
  if (tool && tool.description) v.appendChild(el("div", "desc", tool.description.split("\n")[0].slice(0, 200)));
  const argBox = el("div", "card");
  argBox.appendChild(el("div", "label", "参数"));
  const kv = el("div", "kv");
  const entries = s.args && typeof s.args === "object" ? Object.entries(s.args) : [];
  if (!entries.length) kv.appendChild(el("span", "k", "（无）"));
  for (const [k, val] of entries) kv.append(el("span", "k", k), el("span", "v", typeof val === "string" ? rel(val) : JSON.stringify(val, null, 2)));
  argBox.appendChild(kv);
  v.appendChild(argBox);
  const file = fileOf(s.args);
  if (file && !s.running) {
    const b = el("button", "chip open-file", `预览 ${file}`);
    b.type = "button";
    b.onclick = () => { openPanel("files"); preview(file); };
    v.appendChild(b);
  }
  v.appendChild(el("div", "label", "输出"));
  v.appendChild(el("pre", `term${s.running ? " live" : s.ok ? "" : " bad"}`, s.running ? "…" : s.output || "(空)"));
}

// ── 文件页（只能看文件目录里的）────────────────────────────────

/** 工具参数里指向文件目录的路径（写、读、移动的目标），转成相对路径 */
function fileOf(args) { return workspaceFile(args, S?.root); }

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const IMG = /\.(png|jpe?g|gif|webp)$/i;
const fileUrl = (p) => `/api/file?path=${encodeURIComponent(p)}`;
function emptyPane(box, title, text) { const e = el("div", "empty-pane"); e.append(el("b", null, title), text); box.appendChild(e); }

async function loadFiles() {
  const r = await fetch("/api/files").then((x) => x.json()).catch(() => ({ files: [] }));
  const box = $("files");
  box.textContent = "";
  $("fileCount").textContent = r.files.length || "";
  if (!r.files.length) emptyPane(box, "还没有文件", "可以说「在 sandbox 里建一个 todo.md」");
  for (const f of r.files) {
    const row = el("div", `item click${previewing === f.path ? " on" : ""}`);
    const g = el("div", "grow");
    g.append(el("div", "name", f.path), el("div", "sub", `${fmtSize(f.size)} · ${stamp(f.mtime)}`));
    row.append(icon(IMG.test(f.path) ? "image" : "file", 16, "lead"), g);
    row.onclick = () => preview(f.path);
    box.appendChild(row);
  }
}

let previewing = null;
async function preview(path) {
  previewing = path;
  $("preview").hidden = false;
  $("files").classList.add("short");
  $("previewName").textContent = path;
  $("previewRaw").href = fileUrl(path);
  const body = $("previewBody");
  body.textContent = "";
  if (IMG.test(path)) { const img = el("img"); img.src = `${fileUrl(path)}&t=${Date.now()}`; body.appendChild(img); $("previewMeta").textContent = ""; return; }
  const r = await fetch(fileUrl(path));
  if (!r.ok) { const j = await r.json().catch(() => ({})); body.appendChild(el("div", "sys err", j.error || String(r.status))); $("previewMeta").textContent = ""; return; }
  const text = await r.text();
  $("previewMeta").textContent = `${text.split("\n").length} 行`;
  if (/\.(md|markdown)$/i.test(path)) { const d = el("div", "md"); d.innerHTML = md(text); body.appendChild(d); }
  else body.appendChild(el("pre", "raw", text));
}
$("previewClose").onclick = () => { previewing = null; $("preview").hidden = true; $("files").classList.remove("short"); };

let tabNow = "pc";
function switchTab(name) {
  tabNow = name;
  if (name === "files") loadFiles();
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.dataset.pane === name));
  document.querySelectorAll(".place[data-open]").forEach((b) => b.classList.toggle("on", !app.classList.contains("panel-closed") && b.dataset.open === name));
}

// ── 侧栏和各处的状态 ──────────────────────────────────────────

function renderSessions() {
  const q = $("search").value.trim().toLowerCase();
  const list = $("sessions");
  list.textContent = "";
  const shown = S.sessions.filter((s) => !q || (s.title || "").toLowerCase().includes(q) || s.id.includes(q));
  if (!shown.length) list.appendChild(el("div", "side-empty", q ? "没有找到" : "还没有会话"));
  for (const s of shown) {
    const on = s.id === S.session.id;
    const b = el("button", `row${on ? " on" : ""}`);
    b.type = "button";
    if (on) b.setAttribute("aria-current", "true");
    const t = el("div", "row-text");
    const subtitle = el("div", "row-sub", sessionStatus[s.status] || `${stamp(s.mtime)} · ${s.messages} 条`);
    if (s.status !== "idle") subtitle.prepend(el("span", `row-dot ${s.status}`));
    t.append(el("div", "row-name", s.title || "新会话"), subtitle);
    const avatar = el("span", "avatar");
    const hue = Number.parseInt(s.id.slice(-2), 16);
    avatar.dataset.tone = String(Number.isNaN(hue) ? 0 : hue % 6);
    if (on) document.querySelector(".head-pill .avatar").dataset.tone = avatar.dataset.tone;
    b.append(avatar, t);
    b.onclick = () => {
      showConversation();
      if (!on) api("/api/session", { id: s.id }).catch(() => {});
    };
    list.appendChild(b);
  }
}

function renderEngines() {
  const options = $("engineOptions");
  options.replaceChildren(el("div", "engine-menu-label", "执行引擎"));
  for (const engine of S.engines) {
    const button = el("button");
    button.type = "button";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", String(engine.id === S.engine));
    button.disabled = !engine.available || (engine.id !== S.engine && (S.busy || S.queued.length > 0));
    const label = el("span", null, engine.label);
    if (!engine.available) label.append(el("span", "sub", "未安装或未配置"));
    button.append(label);
    if (engine.id === S.engine) button.append(icon("check", 15, "tick"));
    button.onclick = () => { closeMenus(); api("/api/engine", { engine: engine.id, sessionId: S.session.id }).catch(() => {}); };
    options.append(button);
  }
}

function renderSide() {
  renderEngines();
  $("model").textContent = S.model;
  $("model").title = `模型 ${S.model}`;
  const cur = S.sessions.find((s) => s.id === S.session.id);
  $("pillThread").textContent = (cur && cur.title) || "新会话";
  renderSessions();

  // 权限模式：输入框里的小胶囊
  $("modeName").textContent = S.mode;
  $("modeBtn").classList.toggle("full", S.mode === "full");
  $("modeBtn").title = `权限模式：${(S.modes.find((m) => m.id === S.mode) || {}).label || S.mode}`;
  const mm = $("modeMenu");
  mm.textContent = "";
  for (const m of S.modes) {
    const b = el("button");
    b.type = "button"; b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", String(m.id === S.mode));
    const t = el("span"); t.append(m.id, el("span", "sub", m.label));
    b.append(icon("shield", 16), t);
    if (m.id === S.mode) b.append(icon("check", 16, "tick"));
    b.onclick = () => { closeMenus(); api("/api/mode", { mode: m.id, sessionId: S.session.id }).catch(() => {}); };
    mm.appendChild(b);
  }

  const lf = $("langfuse");
  lf.hidden = !S.traceBase;
  if (S.traceBase) lf.href = S.traceBase.replace(/traces\/$/, "sessions");
  $("meta").textContent = `上下文 ${fmtTokens(S.session.context)} / ${fmtTokens(S.session.contextLimit)}${S.session.compacted ? " · 已折叠" : ""} · 文件 ${S.root.split("/").slice(-2).join("/")}`;
  $("send").classList.toggle("queue", S.workerBusy);
  $("send").replaceChildren(icon(S.workerBusy ? "clock" : "arrow-up", S.workerBusy ? 14 : 16));
  $("send").setAttribute("aria-label", S.workerBusy ? "排队发送" : "发送");
  $("compact").disabled = S.workerBusy;
  $("compact").hidden = S.driver !== "pi";
  $("stopTurn").hidden = !S.busy;
  $("modeBtn").hidden = S.driver !== "pi";

  $("taskCount").textContent = S.tasks.length || "";
  const tasks = $("tasks");
  tasks.textContent = "";
  if (!S.tasks.length) emptyPane(tasks, "没有定时任务", "可以说「每天 9 点提醒我看 todo」");
  for (const t of S.tasks) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, t.prompt), el("div", "sub", `${stamp(t.next)} · ${t.repeat}${t.runs ? ` · 跑过 ${t.runs} 次` : ""}`));
    const b = el("button", "chip", "取消"); b.type = "button";
    b.onclick = () => api("/api/task/cancel", { id: t.id }).catch(() => {});
    row.append(icon("calendar-clock", 16, "lead"), g, b);
    tasks.appendChild(row);
  }

  $("memCount").textContent = S.memory.length || "";
  const mem = $("memory");
  mem.textContent = "";
  if (!S.memory.length) emptyPane(mem, "还没有记忆", "聊天时提到你的喜好、习惯或正在做的事，我会记在这里。也可以直接说「记住……」");
  for (const f of S.memory) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, f.text), el("div", "sub", [f.topic, f.date, f.until && `${f.until} 后失效`].filter(Boolean).join(" · ")));
    row.append(el("span", "tag", f.id), g);
    mem.appendChild(row);
  }

  $("toolCount").textContent = S.tools.length;
  const tools = $("tools");
  tools.textContent = "";
  for (const t of S.tools) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", "name", t.name), el("div", "sub", (t.description || "").split("\n")[0].slice(0, 140)));
    row.append(el("span", "tag", t.source), g);
    tools.appendChild(row);
  }
}

// ── 事件 ───────────────────────────────────────────────────────

function onSnapshot(snap) {
  const switched = sessionShown !== snap.session.id;
  if (switched && sessionShown) drafts.set(sessionShown, input.value);
  S = snap;
  renderSide();
  if (switched || needsHistory) {
    sessionShown = S.session.id;
    needsHistory = false;
    follow = true;
    renderHistory();
    if (switched) {
      input.value = drafts.get(sessionShown) || "";
      grow();
    }
    input.disabled = false;
    $("send").disabled = false;
  }
  renderQueue();
  if (!S.busy) setActivity(null);
}

function renderQueue() {
  renderOutbox({
    state: S, log, rows: queuedBubbles, el, append, userBubble,
    open: (id) => api("/api/session", { id }),
    cancel: (sendId, sessionId) => api("/api/send/cancel", { sendId, sessionId }),
    review: (turnId, sessionId) => api("/api/turn/review", { turnId, sessionId }),
    draft: (text) => { input.value = [input.value, text].filter(Boolean).join("\n"); grow(); input.focus(); },
  });
  setEmpty();
}

function ensureTurnText() {
  if (!turn.textNode) { turn.textNode = botBubble(null).querySelector(".bubble"); turn.raw = ""; }
  return turn.textNode;
}
function closeText() {
  if (!turn?.textNode) return;
  turn.textNode.innerHTML = md(turn.raw);
  turn.textNode.parentNode.querySelector(".when").textContent = hhmm();
  turn.textNode = null;
}
let paintPending = false;
function paintText() {
  if (paintPending) return;
  paintPending = true;
  requestAnimationFrame(() => {
    paintPending = false;
    if (!turn || !turn.textNode) return;
    const stick = nearBottom();
    turn.textNode.innerHTML = md(turn.raw);
    turn.textNode.classList.toggle("structured", structured(turn.raw));
    if (stick) scrollDown();
  });
}

function onEvent(e, replay = false) {
  if (!replay && e.type === "turn_start" && e.due) alertTask(e.due.task.prompt);
  if (!replay && e.sessionId !== S?.session.id) return;
  switch (e.type) {
    case "input": {
      // 这页发出去的消息已经先画了（排队中）；别的页发的这里补画
      const mine = queuedBubbles.splice(0, e.merged);
      if (mine.length) mine.forEach(settleQueued);
      else userBubble(e.text, false, hhmm());
      if (e.merged > 1) sys("", "merge", `合并了排队的 ${e.merged} 条消息，作为一轮处理`);
      return;
    }
    case "turn_start":
      if (e.kind === "task" && e.due) {
        sys("task", "zap", `定时任务 ${e.due.task.id} · ${e.due.task.prompt}${e.due.late >= 2 ? ` · 晚了 ${e.due.late} 分钟` : ""}`);
      } else if (e.kind === "task" && e.note) sys("task", "zap", `${e.note} · ${e.user.split("\n")[1] ?? e.user}`.slice(0, 200));
      turn = { textNode: null, raw: "" };
      setActivity("等待回复");
      return;
    case "status": setActivity(e.label || (turn && !steps.some((step) => step.running) ? "等待回复" : null)); return;
    case "text":
      if (!turn) turn = { textNode: null, raw: "" };
      ensureTurnText();
      turn.raw += e.delta;
      setActivity(null);
      paintText();
      return;
    case "tool_start": {
      closeText();
      const s = { id: e.id, name: e.name, args: e.args, ok: true, output: "", running: true, phase: "preparing" };
      steps.push(s); toolNode(s);
      setActivity(null);
      if (follow) select(steps.length - 1); else select(current);
      return;
    }
    case "tool_running": {
      const step = steps.findLast((s) => s.id === e.id && s.running);
      if (step) {
        step.phase = "running";
        paintTool(step);
        if (steps[current] === step) select(current);
      }
      return;
    }
    case "tool_end": {
      const s = steps.findLast((x) => x.id === e.id && x.running);
      if (!s) return;
      Object.assign(s, { ok: e.ok, output: e.output, running: false });
      paintTool(s);
      showFile(s);
      if (steps[current] === s) select(current); else $("screen").querySelector(".live-dot").hidden = !steps.some((x) => x.running);
      setActivity("等待回复");
      const f = fileOf(s.args);
      if (f && !replay && tabNow === "files") { loadFiles(); if (previewing === f) preview(f); }
      return;
    }
    case "approval": {
      closeText();
      const card = approvalCard(e);
      if (card._step) {
        card._step.phase = "approval";
        paintTool(card._step);
        if (steps[current] === card._step) select(current);
      }
      setActivity(null);
      return;
    }
    case "approval_done": approvalDone(e.id, e.answer); setActivity("等待回复"); return;
    case "turn_end":
      closeText();
      setActivity(null);
      if (e.error) sys("err", "alert", `[${e.stop}] ${e.error}`);
      else if (e.stop === "aborted") sys("", "ban", "本轮已停止");
      statsLine(e);
      turn = null;
      return;
    case "compact":
      if (e.force || e.result.status === "done" || e.result.reason !== "under threshold") {
        const r = e.result;
        sys("", "fold", r.status === "done" ? `折叠了 ${r.summarized} 条消息，保留 ${r.kept} 条原文 · ${fmtTokens(r.tokensBefore)} → ${fmtTokens(r.tokensAfter)}` : `没折叠：${r.reason}`);
      }
      return;
    case "memory": memoryNote(e.event); return;
    case "error": sys("err", "alert", e.message); return;
  }
}

// 定时任务到点：页面在后台时改标题，开了通知就发系统通知
let titleTimer = null;
function alertTask(text) {
  if (!document.hidden) return;
  if ("Notification" in window && Notification.permission === "granted") new Notification("komo 定时任务", { body: text });
  let on = false;
  clearInterval(titleTimer);
  titleTimer = setInterval(() => { document.title = (on = !on) ? "⏰ komo" : "komo"; }, 1000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { clearInterval(titleTimer); document.title = "komo"; } });

function connect() {
  const es = new EventSource(`/api/events?client=${client}`);
  es.addEventListener("snapshot", (m) => onSnapshot(JSON.parse(m.data)));
  es.addEventListener("event", (m) => onEvent(JSON.parse(m.data)));
  es.onerror = () => { needsHistory = true; setActivity("连接断了，重连中…"); };
  es.onopen = () => { if (!S || !S.busy) setActivity(null); };
}

// ── 输入、菜单、按钮 ───────────────────────────────────────────

const input = $("input");
const grow = () => {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 144)}px`;
  input.closest(".composer-shell").classList.toggle("tall", input.scrollHeight > 32);
};
input.addEventListener("input", grow);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); }
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !S) return;
  input.value = ""; grow();
  // 几个和命令行一样的斜杠命令
  if (text === "/new") return api("/api/new").catch(() => {});
  if (text === "/compact") return api("/api/compact", { sessionId: S.session.id }).catch(() => {});
  if (text.startsWith("/mode ")) return api("/api/mode", { mode: text.slice(6).trim(), sessionId: S.session.id }).catch(() => {});
  const sessionId = S.session.id;
  try {
    await submitOnce(sessionId, text, (sendId) => api("/api/send", { text, sessionId, sendId }));
    if (S.session.id === sessionId) scrollDown();
  } catch {
    if (S.session.id !== sessionId) {
      if (!drafts.get(sessionId)) drafts.set(sessionId, text);
    } else if (!input.value) {
      input.value = text;
      grow();
    }
  }
});

// 起手卡片
const STARTERS = [
  ["bell", "定个提醒", "10 分钟后提醒我喝水"],
  ["file", "写个文件", "在 sandbox 里建一个 todo.md，列三件今天要做的事"],
  ["brain", "记住一件事", "记住：我对花生过敏"],
  ["folder", "看看我的文件", "sandbox 里有哪些文件？挑一个给我讲讲"],
];
for (const [ic, title, prompt] of STARTERS) {
  const b = el("button", "starter"); b.type = "button";
  const t = el("div"); t.append(el("b", null, title), el("span", null, prompt));
  b.append(icon(ic, 16), t);
  b.onclick = () => { input.value = prompt; grow(); input.focus(); };
  $("starters").appendChild(b);
}

function closeMenus() { document.querySelectorAll(".menu").forEach((m) => { m.hidden = true; }); }
function toggleMenu(id) { const m = $(id); const open = m.hidden; closeMenus(); m.hidden = !open; }
$("more").onclick = (e) => { e.stopPropagation(); toggleMenu("moreMenu"); };
$("modeBtn").onclick = (e) => { e.stopPropagation(); toggleMenu("modeMenu"); };
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenus(); });

const newSession = () => {
  showConversation();
  return api("/api/new").then(() => input.focus()).catch(() => {});
};
$("new").onclick = newSession;
$("newThread").onclick = newSession;
$("stopTurn").onclick = () => { closeMenus(); if (S) api("/api/stop", { sessionId: S.session.id, turnId: S.activeTurnId }).catch(() => {}); };
$("compact").onclick = () => { closeMenus(); api("/api/compact", { sessionId: S.session.id }).catch(() => {}); };
$("notify").onclick = async () => {
  closeMenus();
  if (!("Notification" in window)) return sys("err", "alert", "这个浏览器不支持通知");
  const p = await Notification.requestPermission();
  sys("", "bell", p === "granted" ? "已开启：定时任务到点且窗口在后台时会发系统通知" : "没开启通知");
};
$("screen").onclick = () => { const open = app.classList.contains("panel-closed"); setPanel(open); if (open) switchTab(tabNow); else switchTab(tabNow); };
$("panelClose").onclick = () => { setPanel(false); switchTab(tabNow); };
$("sideToggle").onclick = () => setSide(app.classList.contains("side-closed"));
$("search").addEventListener("input", () => S && renderSessions());
document.querySelectorAll("#tabs button").forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
document.querySelectorAll(".place[data-open]").forEach((b) => {
  b.onclick = () => {
    const same = !app.classList.contains("panel-closed") && tabNow === b.dataset.open;
    if (same) { setPanel(false); switchTab(tabNow); } else openPanel(b.dataset.open);
  };
});
$("prev").onclick = () => { if (current > 0) { follow = false; select(current - 1); } };
$("next").onclick = () => { if (current < steps.length - 1) select(current + 1); follow = current === steps.length - 1; $("live").classList.toggle("on", follow); };
$("scrub").oninput = (e) => { follow = Number(e.target.value) === steps.length - 1; select(Number(e.target.value)); };
$("live").onclick = () => { follow = true; select(steps.length - 1); };

document.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "t") { e.preventDefault(); newSession(); }
  else if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); setSide(true); $("search").focus(); }
  else if (mod && e.key === "\\") { e.preventDefault(); setSide(app.classList.contains("side-closed")); }
  else if (e.key === "Escape") closeMenus();
});

connect();
loadFiles();
