// komo 网页：SSE 收事件，fetch 发操作。左边对话，右边"komo 的电脑"显示每次工具调用的完整输入输出（参考 Manus / OpenManus 的布局）。
"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));

let S = null;            // 最近一份 snapshot
let sessionShown = null; // 对话区现在显示的会话
const steps = [];        // 这个会话里所有工具调用 {id, name, args, ok, output, running, node}
let current = -1, follow = true;
let turn = null;         // 正在进行的一轮 {node, text, textNode, raw}
const queuedBubbles = [];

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

const rel = (v) => (S && typeof v === "string" && v.startsWith(S.root) ? v.slice(S.root.length).replace(/^\//, "") || "." : v);
/** 调用的一行摘要：挑最能说明在干什么的参数 */
function argLine(args) {
  if (!args || typeof args !== "object") return "";
  return Object.entries(args).map(([k, v]) => `${k}=${typeof v === "string" ? rel(v) : JSON.stringify(v)}`).join("  ").replace(/\s+/g, " ").slice(0, 160);
}

async function api(path, body = {}) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { note("err", `✗ ${j.error || r.status}`); throw new Error(j.error); }
  return j;
}

const log = $("log");
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 120;
function append(node) {
  const stick = nearBottom();
  log.appendChild(node);
  if (stick) log.scrollTop = log.scrollHeight;
  return node;
}
const scrollDown = () => { log.scrollTop = log.scrollHeight; };
const note = (cls, text) => append(el("div", `note ${cls}`, text));

// ── 对话区 ─────────────────────────────────────────────────────

function userBubble(text, queued) {
  const row = el("div", `msg user${queued ? " queued" : ""}`);
  row.appendChild(el("div", "bubble", text));
  return append(row);
}

function assistantNode() { return append(el("div", "msg assistant")); }

function taskLine(text) {
  const d = el("div", "task");
  d.appendChild(el("span", null, `⏰ ${text}`));
  return append(d);
}

function toolNode(step) {
  const n = el("div", "tool run");
  n.append(el("span", "dot"), el("span", "name", step.name), el("span", "arg", argLine(step.args)));
  n.onclick = () => { follow = false; select(steps.indexOf(step)); switchTab("pc"); };
  step.node = n;
  paintTool(step);
  return append(n);
}
function paintTool(s) {
  s.node.className = `tool ${s.running ? "run" : s.ok ? "ok" : "bad"}${steps[current] === s ? " sel" : ""}`;
}

function statsLine(e) {
  const d = el("div", "stats");
  const total = e.usage.input + e.usage.cacheRead;
  const parts = [`${e.steps} 步`, `${(e.ms / 1000).toFixed(1)}s`, `输入 ${fmtTokens(e.usage.input)}`,
    `缓存 ${fmtTokens(e.usage.cacheRead)}${total ? ` (${Math.round((e.usage.cacheRead / total) * 100)}%)` : ""}`,
    `输出 ${fmtTokens(e.usage.output)}`, `上下文 ${fmtTokens(e.context)}/${fmtTokens(e.contextLimit)}`];
  d.textContent = `── ${parts.join(" · ")} · 追踪 `;
  if (S && S.traceBase) {
    const a = el("a", null, e.traceId.slice(0, 8));
    a.href = S.traceBase + e.traceId; a.target = "_blank"; a.rel = "noopener";
    d.appendChild(a);
  } else d.append(e.traceId.slice(0, 8));
  d.append(" ──");
  return append(d);
}

function approvalCard(a) {
  const card = el("div", "approval");
  card.dataset.id = a.id;
  card.appendChild(el("div", "q", `? ${a.tool}  ${argLine(a.args)}`));
  card.appendChild(el("div", "why", `${(S && S.riskLabels[a.risk]) || a.risk} · 模式 ${a.mode}`));
  const btns = el("div");
  for (const [ans, label, cls] of [["y", "允许", "yes"], ["a", "本会话都允许", ""], ["n", "拒绝", ""]]) {
    const b = el("button", cls, label);
    b.type = "button";
    b.onclick = () => api("/api/approve", { id: a.id, answer: ans }).catch(() => {});
    btns.appendChild(b);
  }
  card.appendChild(btns);
  return append(card);
}
function approvalDone(id, answer) {
  const card = log.querySelector(`.approval[data-id="${id}"]`);
  if (!card) return;
  card.lastChild.replaceWith(el("div", "done", answer === "n" ? "✗ 已拒绝" : answer === "a" ? "✓ 已允许（本会话都允许）" : "✓ 已允许"));
}

function memoryNote(m) {
  const via = m.via === "tool" ? " · 工具" : " · 轮后抽取";
  if (m.type === "added") note("mem-add", `⊕ 记住 ${m.fact.id} ${m.fact.text}${via}`);
  else if (m.type === "forgot") note("mem-forget", `⊖ 忘掉 ${m.fact.id} ${m.fact.text}（${m.reason}）${via}`);
  else note("mem-reject", `⊘ 没记 ${m.text || "(空)"}：原话里找不到「${m.quote}」${via}`);
}

function setActivity(text) {
  const a = $("activity");
  a.hidden = !text;
  a.textContent = text || "";
}

/** 按会话历史重画对话区和步骤 */
function renderHistory() {
  log.textContent = "";
  steps.length = 0; current = -1; turn = null; queuedBubbles.length = 0;
  for (const h of S.history) {
    if (h.role === "user") userBubble(h.text);
    else if (h.role === "task") taskLine(h.text.replace(/^\[scheduled task ([^,\]]+)[^\]]*\]\s*/, "定时任务 $1 · "));
    else if (h.role === "assistant") assistantNode().innerHTML = md(h.text);
    else if (h.role === "summary") {
      const d = el("details", "msg summary");
      d.appendChild(el("summary", null, "更早的对话已折叠成摘要"));
      d.appendChild(el("pre", null, h.text));
      append(d);
    } else if (h.role === "tool") {
      const s = { id: h.id, name: h.name, args: h.args, ok: h.ok, output: h.output, running: false };
      steps.push(s); toolNode(s);
    }
  }
  for (const a of S.approvals) approvalCard(a);
  if (!S.history.length) append(el("div", "empty", "新会话。可以试试：「10 分钟后提醒我喝水」「在 sandbox 里建一个 todo.md」"));
  select(steps.length - 1);
  scrollDown();
}

// ── 右侧：komo 的电脑 ──────────────────────────────────────────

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
  if (!s) { $("pcHead").textContent = "还没有用过工具"; v.appendChild(el("div", "empty", "komo 调用工具时，这里显示它在做什么：参数、完整输出")); return; }
  paintTool(s);
  const tool = S && S.tools.find((t) => t.name === s.name);
  $("pcHead").innerHTML = `${s.running ? "正在使用" : "用过"} <b>${esc(s.name)}</b>`;
  const badges = el("div", "badges");
  badges.append(el("span", `badge ${s.running ? "" : s.ok ? "ok" : "bad"}`, s.running ? "运行中" : s.ok ? "成功" : "失败"));
  if (tool) badges.append(el("span", "badge", tool.source));
  v.appendChild(badges);
  if (tool && tool.description) v.appendChild(el("div", "muted", tool.description.split("\n")[0].slice(0, 200)));
  const argBox = el("div");
  argBox.appendChild(el("div", "label", "参数"));
  const kv = el("div", "kv");
  const entries = s.args && typeof s.args === "object" ? Object.entries(s.args) : [];
  if (!entries.length) kv.appendChild(el("span", "k", "（无）"));
  for (const [k, val] of entries) kv.append(el("span", "k", k), el("span", "v", typeof val === "string" ? rel(val) : JSON.stringify(val, null, 2)));
  argBox.appendChild(kv);
  v.appendChild(argBox);
  const file = fileOf(s.args);
  if (file && !s.running) {
    const b = el("button", "ghost open-file", `预览 ${file}`);
    b.type = "button";
    b.onclick = () => { switchTab("files"); preview(file); };
    v.appendChild(b);
  }
  v.appendChild(el("div", "label", "输出"));
  v.appendChild(el("pre", `term${s.ok || s.running ? "" : " bad"}`, s.running ? "…" : s.output || "(空)"));
}

// ── 文件页（参考 OpenManus 网页的文件预览；只能看文件目录里的）────────────

/** 工具参数里指向文件目录的路径（写、读、移动的目标），转成相对路径 */
function fileOf(args) {
  if (!args || typeof args !== "object" || !S) return null;
  for (const k of ["destination", "path", "source"]) {
    const v = args[k];
    if (typeof v !== "string" || !v.startsWith(S.root + "/")) continue;
    const r = v.slice(S.root.length + 1);
    if (r && !r.split("/").some((p) => p.startsWith("."))) return r;
  }
  return null;
}

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const IMG = /\.(png|jpe?g|gif|webp)$/i;
const fileUrl = (p) => `/api/file?path=${encodeURIComponent(p)}`;

async function loadFiles() {
  const r = await fetch("/api/files").then((x) => x.json()).catch(() => ({ files: [] }));
  const box = $("files");
  box.textContent = "";
  $("fileCount").textContent = r.files.length || "";
  if (!r.files.length) box.appendChild(el("div", "empty", "文件目录还是空的。可以说「在 sandbox 里建一个 todo.md」"));
  for (const f of r.files) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, f.path), el("div", "sub", `${fmtSize(f.size)} · ${new Date(f.mtime).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}`));
    row.append(el("span", "id", IMG.test(f.path) ? "🖼" : /\.md$/i.test(f.path) ? "📝" : "📄"), g);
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
  if (!r.ok) { const j = await r.json().catch(() => ({})); body.appendChild(el("div", "note err", `✗ ${j.error || r.status}`)); $("previewMeta").textContent = ""; return; }
  const text = await r.text();
  $("previewMeta").textContent = `${text.split("\n").length} 行`;
  if (/\.(md|markdown)$/i.test(path)) { const d = el("div", "assistant"); d.innerHTML = md(text); body.appendChild(d); }
  else body.appendChild(el("pre", null, text));
}
$("previewClose").onclick = () => { previewing = null; $("preview").hidden = true; $("files").classList.remove("short"); };

function switchTab(name) {
  if (name === "files") loadFiles();
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.dataset.pane === name));
}

function renderSide() {
  $("model").textContent = S.model;
  const list = $("sessions");
  list.textContent = "";
  for (const s of S.sessions) {
    const b = el("button", `sess${s.id === S.session.id ? " on" : ""}`);
    b.type = "button";
    b.append(el("div", "t", s.title || "（还没说话）"), el("div", "d", `${s.id} · ${new Date(s.mtime).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })} · ${s.messages} 条`));
    b.onclick = () => { if (s.id !== S.session.id) api("/api/session", { id: s.id }).catch(() => {}); };
    list.appendChild(b);
  }
  const modes = $("modes");
  modes.textContent = "";
  for (const m of S.modes) {
    const b = el("button", m.id === S.mode ? "on" : "", m.id);
    b.title = m.label; b.type = "button";
    b.onclick = () => api("/api/mode", { mode: m.id }).catch(() => {});
    modes.appendChild(b);
  }
  const lf = $("langfuse");
  lf.hidden = !S.traceBase;
  if (S.traceBase) lf.href = S.traceBase.replace(/traces\/$/, "sessions");
  $("meta").textContent = `会话 ${S.session.id} · ${S.session.messages} 条消息${S.session.compacted ? " · 已折叠" : ""} · 上下文 ${fmtTokens(S.session.context)} / ${fmtTokens(S.session.contextLimit)} · 文件 ${S.root.split("/").slice(-2).join("/")}`;

  $("taskCount").textContent = S.tasks.length || "";
  const tasks = $("tasks");
  tasks.textContent = "";
  if (!S.tasks.length) tasks.appendChild(el("div", "empty", "没有定时任务。可以说「每天 9 点提醒我看 todo」"));
  for (const t of S.tasks) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, t.prompt), el("div", "sub", `${new Date(t.next).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })} · ${t.repeat}${t.runs ? ` · 跑过 ${t.runs} 次` : ""}`));
    const b = el("button", "ghost", "取消");
    b.onclick = () => api("/api/task/cancel", { id: t.id }).catch(() => {});
    row.append(el("span", "id", t.id), g, b);
    tasks.appendChild(row);
  }

  $("memCount").textContent = S.memory.length || "";
  const mem = $("memory");
  mem.textContent = "";
  if (!S.memory.length) mem.appendChild(el("div", "empty", "还没有记忆。每条记忆都要有你的原话作证"));
  for (const f of S.memory) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, f.text), el("div", "sub", `← "${f.quote}" · ${f.date}`));
    row.append(el("span", "id", f.id), g);
    mem.appendChild(row);
  }

  $("toolCount").textContent = S.tools.length;
  const tools = $("tools");
  tools.textContent = "";
  for (const t of S.tools) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, t.name), el("div", "sub", (t.description || "").split("\n")[0].slice(0, 140)));
    row.append(el("span", "id", t.source), g);
    tools.appendChild(row);
  }
}

// ── 事件 ───────────────────────────────────────────────────────

function onSnapshot(snap) {
  S = snap;
  renderSide();
  // 只在换了会话（或第一次）时重画对话，免得冲掉这次打开后才有的统计行、记忆提示
  if (sessionShown !== S.session.id) { sessionShown = S.session.id; renderHistory(); }
  if (!S.busy) setActivity(null);
}

function ensureTurnText() {
  if (!turn.textNode) { turn.textNode = assistantNode(); turn.raw = ""; turn.textNode.classList.add("cursor"); }
  return turn.textNode;
}
function closeText() { if (turn && turn.textNode) { turn.textNode.classList.remove("cursor"); turn.textNode = null; } }
let paintPending = false;
function paintText() {
  if (paintPending) return;
  paintPending = true;
  requestAnimationFrame(() => {
    paintPending = false;
    if (!turn || !turn.textNode) return;
    const stick = nearBottom();
    turn.textNode.innerHTML = md(turn.raw);
    if (stick) scrollDown();
  });
}

function onEvent(e) {
  switch (e.type) {
    case "input": {
      // 这页发出去的消息已经先画了（灰色排队中）；别的页发的这里补画
      const mine = queuedBubbles.splice(0, e.merged);
      if (mine.length) mine.forEach((b) => b.classList.remove("queued"));
      else userBubble(e.text);
      if (e.merged > 1) note("mem-reject", `⋯ 合并了排队的 ${e.merged} 条消息，作为一轮处理`);
      return;
    }
    case "turn_start":
      document.querySelector(".empty")?.remove();
      if (e.kind === "task" && e.due) {
        taskLine(`定时任务 ${e.due.task.id} · ${e.due.task.prompt}${e.due.late >= 2 ? ` · 晚了 ${e.due.late} 分钟` : ""}`);
        alertTask(e.due.task.prompt);
      }
      turn = { textNode: null, raw: "" };
      setActivity("思考中");
      return;
    case "status": setActivity(e.label || (turn ? "思考中" : null)); return;
    case "text":
      if (!turn) turn = { textNode: null, raw: "" };
      ensureTurnText();
      turn.raw += e.delta;
      setActivity(null);
      paintText();
      return;
    case "tool_start": {
      closeText();
      const s = { id: e.id, name: e.name, args: e.args, ok: true, output: "", running: true };
      steps.push(s); toolNode(s);
      setActivity(`运行 ${e.name}`);
      if (follow) select(steps.length - 1); else select(current);
      return;
    }
    case "tool_end": {
      const s = steps.find((x) => x.id === e.id);
      if (!s) return;
      Object.assign(s, { ok: e.ok, output: e.output, running: false });
      paintTool(s);
      if (steps[current] === s) select(current);
      setActivity("思考中");
      const f = fileOf(s.args);
      if (f) { loadFiles(); if (previewing === f) preview(f); }
      return;
    }
    case "approval": closeText(); approvalCard(e); setActivity("等你确认"); return;
    case "approval_done": approvalDone(e.id, e.answer); setActivity("思考中"); return;
    case "turn_end":
      if (turn && turn.textNode) { turn.textNode.innerHTML = md(turn.raw); closeText(); }
      if (e.error) note("err", `✗ [${e.stop}] ${e.error}`);
      statsLine(e);
      turn = null;
      setActivity(null);
      return;
    case "compact":
      if (e.force || e.result.status === "done" || e.result.reason !== "under threshold") {
        const r = e.result;
        note("compact", r.status === "done" ? `⟳ 折叠 ${r.summarized} 条消息 → 摘要 · 保留 ${r.kept} 条原文 · ${fmtTokens(r.tokensBefore)} → ${fmtTokens(r.tokensAfter)}` : `⟳ 没折叠：${r.reason}`);
      }
      return;
    case "memory": memoryNote(e.event); return;
    case "error": note("err", `✗ ${e.message}`); return;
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
  const es = new EventSource("/api/events");
  es.addEventListener("snapshot", (m) => onSnapshot(JSON.parse(m.data)));
  es.addEventListener("event", (m) => onEvent(JSON.parse(m.data)));
  es.onerror = () => { setActivity("连接断了，重连中…"); };
  es.onopen = () => setActivity(null);
}

// ── 输入和按钮 ─────────────────────────────────────────────────

const input = $("input");
const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
input.addEventListener("input", grow);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); }
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  input.value = ""; grow();
  // 几个和命令行一样的斜杠命令
  if (text === "/new") return api("/api/new").catch(() => {});
  if (text === "/compact") return api("/api/compact").catch(() => {});
  if (text.startsWith("/mode ")) return api("/api/mode", { mode: text.slice(6).trim() }).catch(() => {});
  document.querySelector(".empty")?.remove();
  const b = userBubble(text, true);
  queuedBubbles.push(b);
  scrollDown();
  try { await api("/api/send", { text }); } catch { b.remove(); queuedBubbles.splice(queuedBubbles.indexOf(b), 1); }
});
$("new").onclick = () => api("/api/new").catch(() => {});
$("compact").onclick = () => api("/api/compact").catch(() => {});
$("notify").onclick = async () => {
  if (!("Notification" in window)) return note("err", "这个浏览器不支持通知");
  const p = await Notification.requestPermission();
  note("mem-reject", p === "granted" ? "🔔 已开启：定时任务到点且页面在后台时会发系统通知" : "🔔 没开启通知");
};
document.querySelectorAll(".tabs button").forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
$("prev").onclick = () => { if (current > 0) { follow = false; select(current - 1); } };
$("next").onclick = () => { if (current < steps.length - 1) select(current + 1); follow = current === steps.length - 1; $("live").classList.toggle("on", follow); };
$("scrub").oninput = (e) => { follow = Number(e.target.value) === steps.length - 1; select(Number(e.target.value)); };
$("live").onclick = () => { follow = true; select(steps.length - 1); };

connect();
loadFiles();
