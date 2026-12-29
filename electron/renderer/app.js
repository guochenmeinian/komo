import { progressCard } from "./progress.js";
import { renderSessionTools } from "./session-tools.js";
import { chartNode, esc, fileCard, hydrate, inRoot, md, parseCsv, shown, tableOf } from "./render.js";
import { engineLogo } from "./ai-page.js";
import { renderOutbox, submitOnce, approvalTarget, producedFiles, sessionStatus, toolLabel, workspaceFile } from "./activity.js";
import { appMark } from "./app-marks.js";
import { createSettings } from "./settings.js";
import { renderBrief } from "./brief.js";
import { transition } from "./drawer.js";
import { CONTEXT } from "./study-context.js";
import { readable } from "./reader.js";
import { createChatTabs } from "./chat-tabs.js";
import { createRail } from "./rail.js";
import { bindMusicTools } from "./music-tools.js";
import { createSongs, isVideoLink } from "./songs.js";

"use strict";

const desktop = window.komo;
document.documentElement.dataset.shell = desktop.platform;
const modifier = desktop.platform === "darwin" ? "⌘" : "Ctrl+";
document.querySelectorAll("#new").forEach((button) => { button.title = `新会话 ${modifier}N`; });

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n));
const hhmm = (d = new Date()) => d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
const stamp = (t) => {
  const d = new Date(t), now = new Date();
  return d.toDateString() === now.toDateString() ? hhmm(d) : d.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

// ── 图标：lucide 的路径（ISC 许可），线宽 1.9 ───────────────────
const ICONS = {
  capture: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/><circle cx="12" cy="12" r="4"/>',
  pin: '<path d="m15 3 6 6-3 1-5 5v4l-8-8h4l5-5zM9 15l-6 6"/>',
  "arrow-down": '<path d="M12 5v14m-7-7 7 7 7-7"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h1"/>',
  "arrow-up": '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  "square-pen": '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  puzzle: '<path d="M4 5h5a2.5 2.5 0 1 1 5 0h5v5a2.5 2.5 0 1 1 0 5v5h-5a2.5 2.5 0 1 0-5 0H4v-5a2.5 2.5 0 1 0 0-5z"/>',
  contrast: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/>',
  "calendar-clock": '<path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h5"/><path d="M17.5 17.5 16 16.3V14"/><circle cx="16" cy="16" r="6"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>',
  paperclip: '<path d="m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551"/>',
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
  trash: '<path d="M3 6h18m-2 0-1 14H6L5 6m4 0V3h6v3m-5 4v6m4-6v6"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  rail: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/>',
  plusc: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/>',
  minusc: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  merge: '<path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/>',
  settings: '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/><circle cx="12" cy="12" r="3"/>',
  sparkle: '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/>',
  server: '<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  tuner: '<path d="M2 10v4m4-8v12m4-15v18m4-13v8m4-11v14m4-9v4"/>',
  piano: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M9 13v7m6-7v7"/><path stroke-width="3" d="M9 5v7m6-7v7"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  play: '<path d="m7 4 12 8-12 8z"/>',
  pause: '<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  square: '<rect width="14" height="14" x="5" y="5" rx="2"/>',
  login: '<path d="m10 17 5-5-5-5"/><path d="M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/>',
  logout: '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  flask: '<path d="M14 2v6a2 2 0 0 0 .245.96l5.51 10.08A2 2 0 0 1 18 22H6a2 2 0 0 1-1.755-2.96l5.51-10.08A2 2 0 0 0 10 8V2"/><path d="M6.453 15h11.094"/><path d="M8.5 2h7"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  "server-cog": '<path d="m10.852 14.772-.383.923"/><path d="M13.148 14.772a3 3 0 1 0-2.296-5.544l-.383-.923"/><path d="m13.148 9.228.383-.923"/><path d="m13.53 15.696-.382-.924a3 3 0 1 1-2.296-5.544"/><path d="m14.772 10.852.923-.383"/><path d="m14.772 13.148.923.383"/><path d="M4.5 10H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h18a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-1.5"/><path d="M4.5 14H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h18a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1h-1.5"/><path d="M6 6h.01"/><path d="M6 18h.01"/><path d="m9.228 10.852-.923-.383"/><path d="m9.228 13.148-.923.383"/>',
  "check-circle": '<path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/>',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
  pen: '<path d="M4 20c1.2-3.6 2-5.4 3.2-6.6L16.6 4a2.4 2.4 0 0 1 3.4 3.4l-9.4 9.4C9.4 18 7.6 18.8 4 20Z"/><path d="m14.5 6.2 3.3 3.3"/>',
  gem: '<path d="M8 3h7l5 6.5L12.5 21 4 10Z"/><path d="M8 3l1.5 7L12.5 21 15 10V3M4 10h5.500L15 10l5-.5"/>',
  minus: '<path d="M5 12h14"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M14 4v16"/>',
  message: '<path d="M21 11.5a8.4 8.4 0 0 1-12.2 7.5L3 21l2-5.6A8.4 8.4 0 1 1 21 11.5Z"/>',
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
$("searchKey").textContent = modifier + "K";

let S = null;            // 最近一份 snapshot
let sessionShown = null; // 对话区现在显示的会话
const steps = [];        // 这个会话里所有工具调用 {id, name, args, ok, output, running, node, run}
let current = -1, follow = true;
let turn = null;         // 正在进行的一轮 {textNode, raw, run, started}
let lastRun = null;      // 最近一个步骤胶囊；中间夹了文字就开新的
const queuedBubbles = [];
const drafts = new Map();
const preparations = new Set();

// ── 小工具 ─────────────────────────────────────────────────────

const rel = (v) => (S && typeof v === "string" && v.startsWith(S.root) ? v.slice(S.root.length).replace(/^\//, "") || "." : v);

async function command(action, ...args) {
  const origin = S?.session.id;
  try {
    const result = await desktop[action](...args);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  } catch (error) {
    if (origin === S?.session.id) sys("err", "alert", error.message);
    throw error;
  }
}

// ── 对话区 ─────────────────────────────────────────────────────

const log = $("log");
const scroller = $("scroller");
const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
// 图片、表格是后来才读出来的：原本停在最底下的话，内容变高了继续贴着底；人往上翻过就不动
let pinned = true, lastTop = 0;
const scrollDown = () => { pinned = true; scroller.scrollTop = scroller.scrollHeight; };
scroller.addEventListener("scroll", () => {
  if (nearBottom()) pinned = true;
  else if (scroller.scrollTop < lastTop) pinned = false;
  lastTop = scroller.scrollTop;
}, { passive: true });
new ResizeObserver(() => { if (pinned) scrollDown(); }).observe(log);
const jump = $("jumpLatest");
function updateJump() { jump.hidden = nearBottom(); }
scroller.addEventListener("scroll", updateJump, { passive: true });
const scrollSize = new ResizeObserver(updateJump);
scrollSize.observe(log);
scrollSize.observe(scroller);
jump.onclick = () => {
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  input.focus({ preventScroll: true });
};
let unloaded = () => [];
createRail({ $, el, scroller, log, older: () => unloaded(), load() { pinned = false; while ($("olderMessages")) $("olderMessages").click(); } });
let presence = null; // "思考中"那一行，始终在最后
let lastMessageTime = 0;
const conversationTime = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "long", hour: "2-digit", minute: "2-digit" });

let restoringHistory = false;
let outputLog = log;
function append(node) {
  const queued = !node.classList.contains("queued") && queuedBubbles[0];
  const before = queued || presence;
  if (before?.parentNode === outputLog) outputLog.insertBefore(node, before);
  else outputLog.appendChild(node);
  if (restoringHistory) node.classList.add("restored");
  return node;
}
function setEmpty() { if (!restoringHistory) $("chat").classList.toggle("empty", !log.querySelector(".msg, .run, .sys, details")); }

function showMessageTime(timestamp, row) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return;
  const date = new Date(timestamp);
  if (!lastMessageTime || date.toDateString() !== new Date(lastMessageTime).toDateString() || timestamp - lastMessageTime > 60 * 60 * 1000) {
    const divider = el("time", "conversation-time", conversationTime.format(date));
    divider.dateTime = date.toISOString();
    outputLog.insertBefore(divider, row);
  }
  lastMessageTime = timestamp;
}

/** 系统行：定时任务、记忆、折叠、错误 */
function sys(cls, ic, text) {
  const d = el("div", `sys ${cls}`);
  d.append(icon(ic, 13), el("span", null, text));
  lastRun = null;
  append(d); setEmpty();
  return d;
}



function userBubble(text, queued, timestamp) {
  const row = el("div", `msg me${queued ? " queued" : ""}`);
  const w = el("span", "when");
  if (queued) w.append(icon("clock", 12), "排队中"); else if (timestamp) w.textContent = hhmm(new Date(timestamp));
  const [body, listed] = text.split(ATTACH_HEAD);
  const [said, selection] = body.split(CONTEXT);
  const bubble = el("div", "bubble", said);
  row.raw = text;
  row.firstSaid = said;
  if (selection) {
    try {
      const sources = [...new Set(JSON.parse(selection).map(x => x.source))].join("、");
      bubble.append(el("small", "quoted-source", sources));
    } catch { bubble.textContent = body; }
  }
  row.append(w, bubble);
  if (listed) {
    const chips = el("div", "msg-files");
    for (const line of listed.split("\n")) {
      const path = line.replace(/^- /, "").trim();
      if (!path) continue;
      if (selection && /\/selection-[a-f0-9-]+\.png$/i.test(path)) continue;
      const chip = el(readable(path) ? "button" : "span", "file-chip");
      if (readable(path)) chip.onclick = () => songs.workspace.documentTab({path});
      chip.append(icon("file", 13), el("span", null, path.split(/[\\/]/).at(-1)));
      chip.title = path;
      chips.append(chip);
    }
    bubble.append(chips);
  }
  const prev = outputLog.lastElementChild === presence ? presence?.previousElementSibling : outputLog.lastElementChild;
  if (prev && prev.classList.contains("me")) row.classList.add("same");
  lastRun = null;
  append(row);
  if (!queued) showMessageTime(timestamp, row);
  setEmpty();
  return row;
}
function settleQueued(row) {
  row.classList.remove("queued");
  const w = row.querySelector(".when"); w.textContent = hhmm();
  showMessageTime(Date.now(), row);
}

// 复制原始 Markdown，流式回复在文本段结束后才提供操作。
function replyActions(row, text, timestamp) {
  const actions = el("div", "reply-actions");
  const copy = el("button", "icon-btn sm");
  copy.type = "button";
  copy.title = "复制回复";
  copy.setAttribute("aria-label", copy.title);
  copy.append(icon("copy", 14));
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.replaceChildren(icon("check", 14));
      setTimeout(() => copy.replaceChildren(icon("copy", 14)), 1500);
    } catch { toast("复制失败，请选中文字后复制"); }
  };
  const save = el("button", "icon-btn sm");
  save.type = "button";
  save.title = "摘录到当前笔记";
  save.setAttribute("aria-label", save.title);
  save.append(icon("book", 14));
  save.onclick = () => {
    const selection = getSelection();
    const selected = selection?.rangeCount && row.contains(selection.getRangeAt(0).commonAncestorContainer) && selection.toString().trim();
    songs.workspace.notes.append(selected || text);
  };
  actions.append(copy, save, el("span", "when", timestamp ? hhmm(new Date(timestamp)) : ""));
  row.append(actions);
}

function botBubble(text, timestamp) {
  const row = el("div", "msg bot");
  const b = el("div", "bubble md");
  row.append(b);
  if (text != null) {
    b.innerHTML = md(text);
    hydrate(b, fileHost);
    replyActions(row, text, timestamp);
  }
  const prev = outputLog.lastElementChild === presence ? presence?.previousElementSibling : outputLog.lastElementChild;
  if (prev && prev.classList.contains("bot")) row.classList.add("same");
  lastRun = null;
  append(row);
  showMessageTime(timestamp, row);
  setEmpty();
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
  button.onclick = () => { group._touched = true; openRun(group, list.hidden); };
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
  if (group._live && !group._touched) group.hidden = true;
}

function openRun(group, open) {
  group._list.hidden = !open;
  group.classList.toggle("open", open);
  group._pill.setAttribute("aria-expanded", String(open));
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

function toolNode(step, live = false) {
  const group = runGroup();
  if (live) group._live = true;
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
  const status = step.running || !step.ok ? stepStatus(step) : "";
  step.summary.replaceChildren(mark, el("span", "name", toolLabel(step.name, step.args)), ...(status ? [el("span", "step-status", status)] : []));
  if (step.node.open) {
    const inspector = el("button", "step-more", "参数和完整输出 ›");
    inspector.type = "button";
    inspector.onclick = () => { follow = false; openPanel("pc"); select(steps.indexOf(step)); };
    step.body.replaceChildren(el("pre", "step-out", step.running ? stepStatus(step) : step.output || "（没有输出）"), inspector);
  }
  paintRun(step.run);
  if (!restoringHistory && step === steps.at(-1)) renderComputerPreview();
}

// 文档用这台电脑的默认应用打开，别的在右边预览
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|od[tsp])$/i;
async function ask(action, ...args) {
  const result = await desktop[action](...args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
function readInWorkspace(path) {
  const relative = inRoot(path, S.root);
  songs.workspace.documentTab({ path: relative ? S.root + "/" + relative : path });
}
const fileHost = {
  icon,
  root: () => S.root,
  read: (path) => ask("previewFile", path),
  thumbnail: (path) => ask("fileThumbnail", path),
  open: (path) => {
    if (readable(path)) return readInWorkspace(path);
    if (DOCUMENT.test(path)) return void command("openFile", path).catch(() => {});
    openPanel("files"); void preview(path);
  },
};

/** 同一轮里同一个文件只留最新的一张卡片 */
function appendFile(path, caption) {
  for (let node = outputLog.lastElementChild; node && !node.classList.contains("me"); ) {
    const before = node.previousElementSibling;
    if (node.dataset.path === path) node.remove();
    node = before;
  }
  append(fileCard(path, caption, fileHost));
}

function showFile(step) {
  if (!step.ok) return;
  const song = /(?:^|_)song_transcribe$/.test(step.name) && /song ([0-9a-f]{8}): "(.*)"/.exec(step.output);
  if (song) return append(songs.card(song[1], song[2]));
  const item = shown(step.name, step.args);
  if (item?.kind === "chart") return append(chartNode(item.input));
  const path = item && inRoot(item.input.path, S.root);
  if (path) return appendFile(path, item.input.caption);
  for (const file of producedFiles(step.name, step.args, S.root)) appendFile(file);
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
    b.onclick = () => command("approve", a.id, ans, sessionId).catch(() => {});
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

const SKILL_NOTE = { created: "学会了", updated: "更新了技能", deleted: "删掉了技能" };
function skillNote(e) {
  const { action, title, name, rev } = e.event;
  if (e.sessionId && e.sessionId !== S.session.id) return; // 别的会话里学到的，设置页里能看到
  const row = sys(action === "deleted" ? "mem-forget" : "mem-add", action === "deleted" ? "minusc" : "plusc", `${SKILL_NOTE[action]}「${title}」`);
  const look = el("button", "sys-link", "查看"), undo = el("button", "sys-link", "撤销");
  look.type = undo.type = "button";
  look.onclick = () => settings.open("skills");
  undo.onclick = async () => {
    undo.disabled = true;
    try { await command("skillUndo", name, rev); undo.textContent = "已撤销"; } catch { undo.disabled = false; }
  };
  row.append(look, undo);
}

const live = { since: 0, steps: 0, timer: null, card: null };
function toolActivity() {
  const running = steps.filter(s => s.running);
  if (running.some(s => s.phase === "approval")) return setActivity("等你确认");
  const step = running.at(-1);
  const count = running.length > 1 ? running.length + " 项并行 · " : "";
  setActivity(step ? count + stepPhrase(step.name, step.args) : "等待回复");
}
function setActivity(text) {
  if (!text && !presence && $("pillWork").hidden) return;
  if (text && $("pending").querySelector(".ask-card") && text !== "正在停止") text = "等你确认";
  if (text && presence && $("pillWork").dataset.step === text && live.cardSteps === live.steps) return;
  live.cardSteps = live.steps;
  $("pillWork").hidden = !text;
  if (text) $("pillWork").dataset.step = text;
  else delete $("pillWork").dataset.step;
  const sub = $("sessions").querySelector(".session-entry.on .row-sub");
  const running = S?.sessions.find((x) => x.id === S.session.id)?.status === "running";
  if (sub && running && text) sub.textContent = text;
  if (!text) {
    presence?.remove();
    presence = live.card = null;
    clearInterval(live.timer);
    live.timer = null;
    return;
  }
  if (!presence) {
    if (!live.since) live.since = Date.now();
    const card = live.card = progressCard({
      el, icon, since: live.since,
      stop: () => $("stopQuick").click(),
      confirm: () => {
        const card = $("pending").querySelector(".ask-card");
        card?.scrollIntoView({block:"nearest"});
        card?.querySelector("summary")?.focus();
      },
      inspect: step => {
        follow = !step;
        openPanel("pc");
        select(step ? steps.indexOf(step) : steps.length - 1);
      },
    });
    presence = card.root;
    log.appendChild(presence);
    live.timer = setInterval(() => card.tick(),1000);
  }
  const state = text === "等你确认" ? "approval" : text === "正在停止" ? "stopping" :
    text === "等待回复" && !live.steps ? "wait" : "active";
  live.card.update(text, state, live.steps > 0);
}

/** 一步工具在状态行里的说法：读 app.ts、搜索「admit」、运行 npm test… */
function stepPhrase(name, args) {
  const a = args && typeof args === "object" ? args : {};
  const base = String(name).replace(/^mcp__[^_]+__|^[a-z0-9-]+__/i, "");
  const file = (p) => String(p ?? "").split(/[\\/]/).filter(Boolean).at(-1) || "文件";
  const cut = (t, n = 36) => { t = String(t ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
  switch (base.toLowerCase()) {
    case "read": case "read_note": return `读 ${file(a.path ?? a.file_path ?? a.note)}`;
    case "grep": case "search_notes": return `搜索「${cut(a.pattern ?? a.query, 24)}」`;
    case "find": case "glob": case "ls": case "list_notes": return `找文件 ${cut(a.pattern ?? a.glob ?? a.path ?? a.folder ?? "", 24)}`.trim();
    case "edit": return `改 ${file(a.path ?? a.file_path)}`;
    case "write": case "write_note": return `写 ${file(a.path ?? a.file_path)}`;
    case "bash": case "command": case "shell": return `运行 ${cut(a.command ?? a.cmd)}`;
    case "web_search": case "websearch": return `搜网页「${cut(a.query, 24)}」`;
    case "web_fetch": case "webfetch": { try { return `读网页 ${new URL(a.url).host}`; } catch { return "读网页"; } }
    case "trigger": case "check_back": case "wait_until": return "设置自动化";
    default: return `调用 ${cut(name, 30)}`;
  }
}

/** 按会话历史重画对话区和步骤 */
function renderHistory() {
  // 回放期间不逐条测量滚动高度，等整段消息就绪后再定位。
  restoringHistory = true;
  try { restoreMessages(); } finally { restoringHistory = false; }
  setEmpty();
  select(steps.length - 1);
  scrollDown();
}
const PAGE_SIZE = 48;
function drawMessages(items) {
  for (const h of items) {
    if (h.role === "user") userBubble(h.text, false, h.timestamp);
    else if (h.role === "task") sys("task", "zap", h.text.replace(/^\[(?:scheduled task|automation) ([^,\] ]+)[^\]]*\]\s*/, "自动化 $1 · ").replace(/^\[check back (\w+)[^\]]*\]\s*/, "回来看看 $1 · ").replace(/^\[wait (\w+) "([^"]*)"[^\]]*\].*/s, "等待 $1 · $2").replace(/^\[assignment (\S+) from conversation [^\]]*\]\s*/, "委派 $1 · ").replace(/^\[assignment (\S+) (\w+)\]\s*/, "委派 $1 的结果（$2） · "));
    else if (h.role === "assistant") botBubble(h.text, h.timestamp);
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
}

// 只构建新的一页，不替换用户正在阅读的节点、进行中的回复或审批卡。
function prependMessages(items, anchor) {
  const fragment = document.createDocumentFragment();
  const count = steps.length, tail = lastRun, timestamp = lastMessageTime;
  outputLog = fragment;
  lastRun = null;
  lastMessageTime = 0;
  restoringHistory = true;
  try { drawMessages(items); }
  finally {
    outputLog = log;
    lastRun = tail;
    lastMessageTime = timestamp;
    restoringHistory = false;
  }
  const added = steps.splice(count);
  if (added.length) {
    steps.unshift(...added);
    select(current + added.length);
    renderComputerPreview();
  }
  log.insertBefore(fragment, anchor);
}

function restoreMessages() {
  log.textContent = "";
  $("pending").textContent = "";
  clearInterval(live.timer); live.timer = null;
  presence = live.card = null; live.since = live.steps = 0; lastRun = null;
  lastMessageTime = 0;
  steps.length = 0; current = -1; turn = null; queuedBubbles.length = 0;
  const history = S.history;
  let start = Math.max(0, history.length - PAGE_SIZE);
  unloaded = () => history.slice(0, start);
  if (start) {
    const older = el("button", "btn quiet older-messages");
    older.type = "button";
    older.id = "olderMessages";
    const label = () => { older.textContent = `加载更早的消息（还剩 ${start} 条）`; };
    label();
    log.append(older);
    older.onclick = () => {
      const end = start;
      start = Math.max(0, start - PAGE_SIZE);
      const anchor = older.nextElementSibling;
      const top = anchor.getBoundingClientRect().top;
      prependMessages(history.slice(start, end), anchor);
      if (start) label(); else older.remove();
      pinned = false;
      scroller.scrollTop += anchor.getBoundingClientRect().top - top;
    };
  }
  drawMessages(history.slice(start));
  for (const event of S.live) onEvent(event, true);
  for (const a of S.approvals) {
    if (!$("pending").querySelector(`.ask-card[data-id="${a.id}"]`)) approvalCard(a);
  }
}

// ── 右侧：komo 的电脑 ──────────────────────────────────────────

const app = $("app");
const store = { get: (k, d) => localStorage.getItem(`komo.${k}`) ?? d, set: (k, v) => localStorage.setItem(`komo.${k}`, v) };
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applySkin() {
  const choice = store.get("skin", "daylight");
  document.documentElement.dataset.skin = choice === "system" ? (darkQuery.matches ? "midnight" : "daylight") : choice;
  const label = document.documentElement.dataset.skin === "midnight" ? "切换到浅色" : "切换到深色";
  $("themeToggle").title = label;
  $("themeToggle").setAttribute("aria-label", label);
}
$("themeToggle").onclick = () => setAppearance(document.documentElement.dataset.skin === "midnight" ? "daylight" : "midnight");
function setAppearance(choice) { store.set("skin", choice); applySkin(); }
darkQuery.addEventListener("change", applySkin);
applySkin();

const narrow = matchMedia("(max-width: 760px)");
const overlay = matchMedia("(max-width: 1060px)");
let panelOpener;
function setPanel(open, remember = true) {
  $("panel").hidden = !open;
  app.classList.toggle("panel-closed", !open);
  $("screen").classList.toggle("on", open);
  $("screen").setAttribute("aria-expanded", open);
  if (remember && !overlay.matches && (!open || !app.classList.contains("has-song"))) store.set("panel", open ? "1" : "0");
}
function openPanel(tab) {
  if (tab === "memory" && S?.hindsight) void ask("refreshHindsight").catch(() => {});
  if (narrow.matches) setSide(false);
  setPanel(true);
  switchTab(tab);
}
function showConversation() {
  if (narrow.matches) setSide(false);
  if (overlay.matches) setPanel(false);
}
function restorePanel() { setPanel(!app.classList.contains("has-song") && !overlay.matches && store.get("panel", "0") === "1", false); }
overlay.addEventListener("change", restorePanel);
restorePanel();
function setSide(open, remember = true) {
  app.classList.toggle("side-closed", !open);
  $("sidebar").inert = !open;
  if (remember && !narrow.matches) store.set("side", open ? "1" : "0");
  else if (open && narrow.matches) setPanel(false, false);
  $("sideToggle").title = open ? "收起侧栏" : "展开侧栏";
  $("sideToggle").setAttribute("aria-label", $("sideToggle").title);
  $("sideToggle").setAttribute("aria-expanded", open);
}
function restoreSide() {
  const covered = app.classList.contains("has-song") && innerWidth < 1200;
  setSide(!covered && !narrow.matches && store.get("side", "1") === "1", false);
}
narrow.addEventListener("change", restoreSide);
const compactScore = matchMedia("(max-width: 1199px)");
compactScore.addEventListener("change", () => {
  if (app.classList.contains("has-song")) restoreSide();
});
$("panes").addEventListener("pointerdown", e => {
  if (!$("panel").hidden && app.classList.contains("has-song") && !e.target.closest("#screen")) setPanel(false);
  if (!app.classList.contains("has-song")) return;
  if (compactScore.matches && !app.classList.contains("side-closed") && !e.target.closest("#libraryToggle, #readerSide")) setSide(false, false);
});
restoreSide();
$("chat").addEventListener("pointerdown", (event) => {
  if (narrow.matches && !app.classList.contains("side-closed") && !event.target.closest("#sideToggle")) setSide(false);
  if (overlay.matches && !app.classList.contains("panel-closed") && !event.target.closest("#screen")) setPanel(false);
});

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
  $("live").setAttribute("aria-pressed", follow);
  $("prev").disabled = current <= 0;
  $("next").disabled = current >= steps.length - 1;
  scrub.disabled = steps.length < 2;
  $("live").disabled = !steps.length;
  const v = $("viewer");
  v.textContent = "";
  const live = steps.some((x) => x.running);
  $("screen").querySelector(".live-dot").hidden = !live;
  scrub.closest(".steps").hidden = !steps.length;
  if (!s) {
    if (!steps.length) renderComputerPreview();
    $("pcHead").textContent = "";
    const e = el("div", "empty-pane");
    e.append(el("b", null, "暂无工具步骤"), "Komo 调用工具时，这里会显示参数和结果。");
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

function renderComputerPreview() {
  const last = steps.at(-1);
  const output = $("computerOutput");
  output.closest(".computer-preview").hidden = !last;
  $("activityTitle").textContent = last ? "最近操作" : "本次对话还没有调用工具";
  document.querySelector(".computer-action").hidden = !last;
  $("computerStep").textContent = last ? toolLabel(last.name, last.args) : "等待工具运行";
  $("computerStepState").textContent = last ? stepStatus(last) : "";
  output.hidden = !last;
  output.textContent = last ? last.output?.slice(0, 1200) || stepStatus(last) : "";
}

// ── 文件页（只能看文件目录里的）────────────────────────────────

/** 工具参数里指向文件目录的路径（写、读、移动的目标），转成相对路径 */
function fileOf(args) { return workspaceFile(args, S?.root); }

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const IMG = /\.(png|jpe?g|gif|webp)$/i;
function emptyPane(box, title, text = "") {
  const empty = el("div", "empty-pane");
  empty.append(el("b", null, title), text);
  box.appendChild(empty);
}

let fileListVersion = 0;
let previewVersion = 0;
let previewing = null;

async function loadFiles() {
  const version = ++fileListVersion;
  const result = await desktop.listFiles().catch((error) => ({ ok: false, error: error.message }));
  if (version !== fileListVersion) return;
  const box = $("files");
  box.textContent = "";
  if (!result.ok) {
    emptyPane(box, "文件列表读取失败", result.error);
    return;
  }

  const files = result.value;
  if (!files.length) emptyPane(box, "还没有文件");
  for (const file of files) {
    const row = el("button", `item click${previewing === file.path ? " on" : ""}`);
    row.type = "button";
    row.dataset.path = file.path;
    row.setAttribute("aria-pressed", previewing === file.path);
    const detail = el("div", "grow");
    detail.append(el("div", "name", file.path), el("div", "sub", `${fmtSize(file.size)} · ${stamp(file.mtime)}`));
    row.append(icon(IMG.test(file.path) ? "image" : "file", 16, "lead"), detail);
    row.onclick = () => void preview(file.path);
    box.appendChild(row);
  }
}

async function preview(path) {
  const version = ++previewVersion;
  previewing = path;
  document.querySelectorAll("#files button").forEach((row) => {
    const selected = row.dataset.path === path;
    row.classList.toggle("on", selected);
    row.setAttribute("aria-pressed", selected);
  });
  $("preview").hidden = false;
  $("files").classList.add("short");
  $("previewName").textContent = path;
  $("previewMeta").textContent = "";
  $("previewRaw").disabled = true;
  const body = $("previewBody");
  body.textContent = "正在读取…";

  const result = await desktop.previewFile(path).catch((error) => ({ ok: false, error: error.message }));
  if (version !== previewVersion) return;
  body.textContent = "";
  if (!result.ok) {
    if (readable(path)) {
      readInWorkspace(path);
      return;
    }
    $("previewRaw").disabled = false;
    body.append(el("div", "sys", result.error));
    if (DOCUMENT.test(path)) {
      const open = el("button", "btn secondary", "用默认应用打开");
      open.type = "button";
      open.onclick = () => void command("openFile", path).catch(() => {});
      body.append(open);
    }
    return;
  }

  $("previewRaw").disabled = false;
  const { type, base64, text } = result.value;
  if (base64 !== undefined) {
    const image = el("img");
    image.alt = path;
    image.src = `data:${type};base64,${base64}`;
    body.append(image);
    return;
  }

  $("previewMeta").textContent = `${text.split("\n").length} 行`;
  if (/\.(md|markdown)$/i.test(path)) {
    const content = el("div", "md");
    content.innerHTML = md(text);
    hydrate(content, fileHost);
    body.append(content);
  } else if (/\.(csv|tsv)$/i.test(path)) {
    body.append(tableOf(parseCsv(text, /\.tsv$/i.test(path) ? "\t" : ","), 500));
  } else {
    body.append(el("pre", "raw", text));
  }
}

$("previewRaw").onclick = () => {
  if (previewing) void command("revealFile", previewing).catch(() => {});
};
$("previewClose").onclick = () => {
  previewVersion++;
  previewing = null;
  $("preview").hidden = true;
  $("files").classList.remove("short");
  void loadFiles();
};

const panelTitles = { home: "会话活动", pc: "工具记录", tasks: "自动化", memory: "记忆", files: "工作区文件", tools: "应用与工具" };
let tabNow = "home";
function switchTab(name) {
  tabNow = name;
  if (name === "files") loadFiles();
  $("panelTitle").textContent = panelTitles[name];
  $("panelBack").hidden = name === "home";
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.dataset.pane === name));

}

// ── 侧栏和各处的状态 ──────────────────────────────────────────

let renameTarget;
function sessionMenu(event, session) {
  event.preventDefault();
  closeMenus();
  renameTarget = session;
  const menu = $("sessionMenu");
  menu.hidden = false;
  menu.style.left = Math.max(6, Math.min(event.clientX, innerWidth - menu.offsetWidth - 6)) + "px";
  menu.style.top = Math.max(6, Math.min(event.clientY, innerHeight - menu.offsetHeight - 6)) + "px";
  $("renameSession").focus();
}
$("renameSession").onclick = () => {
  closeMenus();
  $("renameInput").value = renameTarget.title || "";
  $("renameDialog").showModal();
  $("renameInput").select();
};
$("pillThread").ondblclick = () => {
  renameTarget = S.sessions.find(s => s.id === S.session.id);
  if (renameTarget) $("renameSession").click();
};
$("renameByAi").onclick = () => { $("renameSession").click(); $("suggestName").click(); };
$("suggestName").onclick = async () => {
  const target = renameTarget, button = $("suggestName"), label = button.querySelector("span");
  button.disabled = true;
  label.textContent = "起名中…";
  try {
    const name = await ask("suggestTitle", target.id);
    // 等的时候可能已经关掉，或换成给另一段对话改名
    if ($("renameDialog").open && renameTarget === target) { $("renameInput").value = name; $("renameInput").select(); }
  } catch (error) { toast(error.message); }
  button.disabled = false;
  label.textContent = "AI 起名";
};
$("cancelRename").onclick = () => $("renameDialog").close();
$("renameForm").onsubmit = async event => {
  event.preventDefault();
  const name = $("renameInput").value.trim();
  if (!name) return $("renameInput").focus();
  try {
    await command("renameSession", renameTarget.id, name);
    $("renameDialog").close();
    if (search.value.trim()) filterSidebar();
  } catch { /* command reports the error */ }
};
function renderSessions() {
  const q = $("search").value.trim().toLowerCase();
  const list = $("sessions");
  list.textContent = "";
  const shown = S.sessions.filter((s) => !q || (s.title || "").toLowerCase().includes(q) || s.id.includes(q));
  const ids = new Set(shown.map((s) => s.id));
  for (const hit of matches) {
    if (!q || ids.has(hit.id)) continue;
    shown.push({ ...hit, status: S.sessions.find((s) => s.id === hit.id)?.status ?? "idle" });
  }
  if (!shown.length) list.appendChild(el("div", "side-empty", searchState || (q ? "没有找到" : "还没有会话")));
  for (const s of shown) {
    const on = s.id === S.session.id;
    const row = el("div", `session-entry${on ? " on" : ""}`);
    row.oncontextmenu = event => sessionMenu(event, s);
    const b = el("button", `row${on ? " on" : ""}`);
    b.type = "button";
    if (on) b.setAttribute("aria-current", "true");
    const t = el("div", "row-text");
    const working = ["queued", "running", "approval"].includes(s.status);
    const step = on && s.status === "running" ? $("pillWork").dataset.step : "";
    t.append(el("div", "row-name", s.title || "新会话"));
    const status = step || sessionStatus[s.status] || s.excerpt;
    if (status) t.append(el("div", "row-sub", status));
    b.title = [s.title, status || `${s.messages} 条消息`, stamp(s.mtime)].filter(Boolean).join(" · ");
    const updated = el("time", "row-time", stamp(s.mtime).split(" ").at(-1));
    updated.title = stamp(s.mtime);
    updated.dateTime = new Date(s.mtime).toISOString();
    const avatar = el("span", "avatar");
    const hue = Number.parseInt(s.id.slice(-2), 16);
    avatar.dataset.tone = String(Number.isNaN(hue) ? 0 : hue % 6);
    if (on) $("pillThread").closest(".head-title").querySelector(".avatar").dataset.tone = avatar.dataset.tone;
    b.append(avatar, t, updated);
    if (s.status !== "idle") b.append(el("span", `row-dot ${s.status}`));
    b.onclick = () => {
      showConversation();
      if (on) songs.workspace.home();
      else command("openSession", s.id).catch(() => {});
    };
    const remove = el("button", "session-trash");
    remove.type = "button";
    remove.title = "删除对话";
    remove.setAttribute("aria-label", `删除对话 ${s.title || s.id}`);
    remove.disabled = working;
    remove.append(icon("trash", 15));
    remove.onclick = async () => {
      remove.disabled = true;
      try {
        await command("trashSession", s.id);
        chatTabs.forget(s.id);
        if (search.value.trim()) filterSidebar();
        toast(`已删除「${(s.title || "新会话").slice(0, 24)}」`, { label: "撤销", run: () => command("restoreSession", s.id).catch(() => {}) });
      } catch {}
      remove.disabled = working;
    };
    row.append(b, remove);
    list.appendChild(row);
  }
}

// ── 模型选择：照 OpenMausBot 的 SimpleModelMenu ─────────────────
// 第一页两行：AI、模型；点 AI 进第二页挑引擎。没登录、没设置的引擎点了不切，在弹层里给出设置步骤。
let modelPage = "main";
let modelQuery = "";
let setupFor = null;
function engineMark(engine, size = "") {
  const m = el("span", `engine-mark ${size}`.trim());
  m.append((engine && engineLogo(engine, size ? 14 : 17)) ?? icon(engine?.id === "pi" ? "sparkle" : "server", size ? 13 : 15));
  return m;
}
function engineMeta(engine) {
  if (engine.state === "ready") return engine.driver === "pi" || engine.kind === "endpoint" ? engine.endpoint?.model ?? "已就绪" : engine.login === "signed-in" ? engine.email ?? "已登录" : engine.detail ? `v${engine.detail}` : "已就绪";
  return { setup: "需要设置", "signed-out": "需要登录", missing: "未安装", failed: "启动失败", checking: "检测中…" }[engine.state] ?? "";
}
const needsUser = (engine) => ["setup", "signed-out", "missing", "failed"].includes(engine.state);

function menuRow(cls, children, onClick) {
  const b = el("button", `mm-row ${cls}`.trim());
  b.type = "button";
  b.setAttribute("role", "menuitem");
  b.append(...children);
  if (onClick) b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
}

const modelLists = new Map();
const EFFORT_LABEL = { low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高", ultra: "极限" };
const MODE_NAME = { ask: "修改前确认", auto: "自动", full: "全部允许" };
function loadModels(engine) {
  if (!modelLists.has(engine)) modelLists.set(engine, command("engineModels", engine).then((list) => { loadedModels[engine] = list; return list; }).catch(() => { modelLists.delete(engine); return null; }));
  return modelLists.get(engine);
}
let loadedModels = {};
/** 当前选的模型在列表里的那一项；没选就是标了默认的 */
function currentModelInfo() {
  const list = loadedModels[S.engine];
  if (!list) return null;
  const id = S.engineChoice?.model;
  return list.find((m) => (id ? m.id === id : m.isDefault)) ?? null;
}
/** 换 AI 要从新对话开始 */
async function startWith(engine) {
  try {
    const id = await command("newSession");
    await command("setEngine", engine.id, id);
    showConversation();
    input.focus();
    toast(`已用 ${engine.label} 开了新对话`);
  } catch {}
}
function renderModelMenu() {
  const menu = $("modelMenu");
  menu.replaceChildren();
  const current = S.engines.find((engine) => engine.id === S.engine);
  const locked = S.busy || S.queued.length > 0, started = S.session.messages > 0;
  if (modelPage === "main") {
    const pi = S.driver === "pi";
    const meta = el("span", `mm-meta${current && needsUser(current) ? " warn" : ""}`, current && needsUser(current) ? engineMeta(current) : "");
    const ai = el("span", "mm-value"); ai.append(engineMark(current, "sm"), el("b", null, current?.label ?? S.engine));
    menu.append(menuRow("", [el("span", "mm-label", "AI"), ai, meta, icon("chevron-right", 14, "mm-chev")], () => { modelPage = "ai"; renderModelMenu(); }));
    const model = el("span", "mm-value");
    {
      const choice = S.engineChoice ?? {};
      model.append(choice.model || pi ? el("span", null, choice.model ?? S.model) : el("span", "mm-quiet", "默认"));
      menu.append(menuRow("", [el("span", "mm-label", "模型"), model, icon("chevron-right", 14, "mm-chev")], () => { modelPage = "models"; modelQuery = ""; renderModelMenu(); }));
      const info = currentModelInfo();
      if (info?.efforts?.length) {
        const effort = el("span", "mm-value");
        effort.append(choice.effort ? el("span", null, EFFORT_LABEL[choice.effort] ?? choice.effort) : el("span", "mm-quiet", pi ? "关闭" : ["默认", EFFORT_LABEL[info.defaultEffort] ?? info.defaultEffort].filter(Boolean).join(" · ")));
        menu.append(menuRow("", [el("span", "mm-label", "推理强度"), effort, icon("chevron-right", 14, "mm-chev")], () => { modelPage = "effort"; renderModelMenu(); }));
      }
      if (info?.fastTier) {
        const fast = choice.fast ?? info.fastByDefault;
        const value = el("span", "mm-value"); value.append(el("span", fast ? null : "mm-quiet", fast ? "快速" : "标准"));
        menu.append(menuRow("", [el("span", "mm-label", "速度"), value, el("span", `mm-switch${fast ? " on" : ""}`)], () => {
          command("setEngineChoice", S.engine, { fast: !fast }, S.session.id).then(() => renderModelMenu()).catch(() => {});
        }));
      }
      if (!modelLists.has(S.engine)) loadModels(S.engine).then((models) => { if (models && modelPage === "main" && !$("modelMenu").hidden) renderModelMenu(); });
    }
    menu.append(el("div", "mm-sep"));
    const mode = el("span", "mm-value"); mode.append(el("span", null, MODE_NAME[S.mode] ?? S.mode));
    if (pi) menu.append(menuRow("", [el("span", "mm-label", "权限"), mode, icon("chevron-right", 14, "mm-chev")], () => { modelPage = "mode"; renderModelMenu(); }));
    menu.append(menuRow("foot", [icon("settings", 15, "mm-gear"), el("span", null, "管理 AI 账户"), icon("chevron-right", 14, "mm-chev")], () => { closeMenus(); settings.open("ai"); }));
  } else if (modelPage === "ai") {
    menu.append(backRow("AI"));
    for (const engine of S.engines.filter((e) => !e.hidden || e.id === S.engine)) {
      const on = engine.id === S.engine;
      const text = el("span", "mm-text");
      text.append(el("span", "mm-name", engine.label), el("span", `mm-sub${needsUser(engine) ? " warn" : ""}`, engineMeta(engine)));
      const end = on ? icon("check", 15, "mm-tick") : started && !needsUser(engine) ? el("span", "mm-new", "新对话") : needsUser(engine) ? icon("chevron-right", 14, "mm-chev") : el("span", "mm-gap");
      const r = menuRow(on ? "on" : "", [engineMark(engine), text, end], () => {
        if (on) { closeMenus(); return; }
        if (needsUser(engine)) { setupFor = engine.id; modelPage = "setup"; renderModelMenu(); return; }
        if (started) { closeMenus(); void startWith(engine); return; }
        if (locked) return;
        closeMenus();
        command("setEngine", engine.id, S.session.id).then(() => toast(`当前会话改用 ${engine.label}`)).catch(() => {});
      });
      r.setAttribute("role", "menuitemradio");
      r.setAttribute("aria-checked", String(on));
      if (!on && !needsUser(engine) && locked && !started) { r.disabled = true; r.title = "回复结束后可切换账户"; }
      menu.append(r);
    }
    if (started) menu.append(el("div", "mm-hint", "对话开始后 AI 不能换，选别的会新开一个对话"));
    else if (locked) menu.append(el("div", "mm-hint", "回复结束后可切换账户"));
    menu.append(el("div", "mm-sep"));
    menu.append(menuRow("foot", [icon("settings", 15, "mm-gear"), el("span", null, "管理 AI 账户"), icon("chevron-right", 14, "mm-chev")], () => { closeMenus(); settings.open("ai"); }));
  } else if (modelPage === "models") {
    menu.append(backRow("模型"));
    const engine = S.engine;
    const pick = (id, name, sub) => {
      const on = (S.engineChoice?.model ?? null) === id;
      const text = el("span", "mm-text");
      text.append(el("span", "mm-name", name));
      if (sub) text.append(el("span", "mm-sub", sub));
      const r = menuRow(on ? "on" : "", [text, on ? icon("check", 15, "mm-tick") : el("span", "mm-gap")], () => {
        closeMenus();
        command("setEngineChoice", engine, { model: id }, S.session.id).then(() => toast(id ? `下一条消息将使用 ${name}` : "已恢复默认模型")).catch(() => {});
      });
      r.setAttribute("role", "menuitemradio"); r.setAttribute("aria-checked", String(on));
      return r;
    };
    const defaultRow = pick(null, "使用默认模型", current?.endpoint?.model);
    menu.append(defaultRow);
    const list = el("div", "mm-list");
    list.append(el("div", "mm-hint", "正在读取可用模型…"));
    menu.append(list);
    loadModels(engine).then((models) => {
      if (modelPage !== "models" || S.engine !== engine) return;
      if (!models?.length) { list.replaceChildren(el("div", "mm-hint", models ? "暂无可选模型" : "未能加载模型列表")); return; }
      const defaultModel = current?.endpoint?.model ?? models.find((m) => m.isDefault)?.label;
      if (defaultModel) defaultRow.replaceWith(pick(null, "使用默认模型", defaultModel));
      const show = () => {
        const q = modelQuery.trim().toLowerCase();
        const found = models.filter((m) => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q));
        list.replaceChildren(...(found.length ? found.slice(0, 80).map((m) => pick(m.id, m.label)) : [el("div", "mm-hint", "没有找到")]),
          ...(found.length > 80 ? [el("div", "mm-hint", `还有 ${found.length - 80} 个模型，可按名称搜索`)] : []));
      };
      if (models.length > 12) {
        const box = el("input", "mm-search");
        box.placeholder = `搜索 ${models.length} 个模型`; box.value = modelQuery; box.spellcheck = false; box.setAttribute("aria-label", "搜索模型");
        box.onclick = (e) => e.stopPropagation();
        box.oninput = () => { modelQuery = box.value; show(); };
        list.before(box);
        box.focus();
      }
      show();
    });
  } else if (modelPage === "effort") {
    menu.append(backRow("推理强度"));
    const info = currentModelInfo();
    const opts = [null, ...(info?.efforts ?? [])];
    const level = info?.defaultEffort;
    const fallback = S.driver === "pi" ? "关闭" : level ? `默认（${EFFORT_LABEL[level] ?? level}）` : "默认";
    for (const id of opts) {
      const on = (S.engineChoice?.effort ?? null) === id;
      const text = el("span", "mm-text");
      text.append(el("span", "mm-name", id ? EFFORT_LABEL[id] ?? id : fallback));
      const r = menuRow(on ? "on" : "", [text, on ? icon("check", 15, "mm-tick") : el("span", "mm-gap")], () => {
        closeMenus(); command("setEngineChoice", S.engine, { effort: id }, S.session.id).catch(() => {});
      });
      r.setAttribute("role", "menuitemradio"); r.setAttribute("aria-checked", String(on));
      menu.append(r);
    }
  } else if (modelPage === "mode") {
    menu.append(backRow("权限"));
    for (const m of S.modes) {
      const on = m.id === S.mode;
      const text = el("span", "mm-text");
      text.append(el("span", "mm-name", MODE_NAME[m.id] ?? m.id), el("span", "mm-sub", m.label));
      const r = menuRow(on ? "on" : "", [icon("shield", 15, "mm-gear"), text, on ? icon("check", 15, "mm-tick") : el("span", "mm-gap")], () => {
        closeMenus(); command("setMode", m.id, S.session.id).catch(() => {});
      });
      menu.append(r);
    }
  } else {
    const engine = S.engines.find((e) => e.id === setupFor);
    menu.append(backRow(engine?.label ?? "设置", "ai"));
    menu.append(setupPane(engine, true));
  }
  hydrateIcons(menu);
}

function backRow(title, to = "main") {
  const head = el("div", "mm-head");
  const back = el("button", "mm-back");
  back.type = "button";
  back.append(icon("chevron-left", 14), "返回");
  back.onclick = (e) => { e.stopPropagation(); modelPage = to; renderModelMenu(); };
  head.append(back, el("b", null, title));
  return head;
}

/** 一个引擎不能用时，告诉人下一步做什么（弹层里和输入框上方都用它） */
function setupPane(engine, compact = false) {
  const pane = el("div", compact ? "mm-setup" : "setup-card");
  if (!engine) return pane;
  const title = el("div", "setup-title");
  title.append(engineMark(engine, "sm"), el("b", null, engine.state === "setup" ? `${engine.label} 还没接上模型` : engine.state === "signed-out" ? `${engine.label} 还没登录` : engine.state === "checking" ? `正在检测 ${engine.label}` : `没找到 ${engine.label}`));
  pane.append(title);
  const actions = el("div", "setup-actions");
  const btn = (text, cls, run) => { const b = el("button", `btn ${cls}`, text); b.type = "button"; b.onclick = (e) => { e.stopPropagation(); run(b); }; return b; };
  if (engine.state === "setup") {
    pane.append(el("p", null, "选一家 API 服务填上 key，或者登录你的 Claude、ChatGPT。"));
    actions.append(btn("去设置", "primary", () => { closeMenus(); settings.open("ai"); }));
  } else if (engine.state === "signed-out") {
    pane.append(el("p", null, `用你自己的 ${engine.driver === "codex" ? "ChatGPT" : "Claude"} 账号，在浏览器里登录。`));
    actions.append(btn(engine.signIn ? "继续登录" : "登录", "primary", () => {
      if (!engine.signIn) void command("aiSignIn", engine.id).catch(() => {});
      closeMenus(); settings.open("ai");
    }));
  } else if (engine.state === "checking") {
    pane.append(el("p", null, "稍等一下，正在看它装没装、登没登录。"));
  } else {
    pane.append(el("p", null, engine.state === "failed" ? "找到了程序但启动失败。可以在设置里重新选它的可执行文件。" : `装好 ${engine.label} 后点「重新检测」，或者在设置里直接选它的可执行文件。`));
    actions.append(btn("在设置里选择", "secondary", () => { closeMenus(); settings.open("ai"); }), btn("重新检测", "primary", async (b) => { b.disabled = true; b.textContent = "检测中…"; try { await command("scanCodingAgents"); } catch {} renderModelMenu(); }));
  }
  if (!compact && engine.state !== "checking") {
    const other = S.engines.find((e) => e.available && e.id !== engine.id);
    if (other) actions.prepend(S.session.messages ? btn(`用 ${other.label} 开新对话`, "quiet", () => startWith(other)) : btn(`改用 ${other.label}`, "quiet", () => command("setEngine", other.id, S.session.id).catch(() => {})));
  }
  pane.append(actions);
  return pane;
}

const panelKeys = new Map();
function changedPanel(name, data) {
  const key = JSON.stringify(data);
  if (panelKeys.has(name) && panelKeys.get(name) === key) return false;
  panelKeys.set(name, key);
  return true;
}

function renderSide() {
  const current = S.engines.find((engine) => engine.id === S.engine);
  $("model").textContent = S.driver === "pi" ? S.model : current?.label ?? "已移除的 AI";
  $("modelButton").title = `${current?.label ?? S.engine} · ${S.model}`;
  $("modelButton").setAttribute("aria-label", `AI 和模型：${$("modelButton").title}`);
  $("modelButton").querySelector(".model-mark").className = `model-mark ${S.driver}`;
  $("modelDot").hidden = !current || !needsUser(current);
  if (!$("modelMenu").hidden) renderModelMenu();
  const cur = S.sessions.find((s) => s.id === S.session.id);
  const title = $("pillThread");
  title.textContent = cur?.title || "Komo";
  title.title = cur ? title.textContent + "\n点一下切换对话，双击重命名" : "点一下切换对话";
  $("sessionId").hidden = !S.session.id;
  if (!cur) delete title.closest(".head-title").querySelector(".avatar").dataset.tone;
  if (changedPanel("sessions", [S.session.id, S.sessions])) renderSessions();

  // 权限模式：输入框里的小胶囊
  $("modeName").textContent = MODE_NAME[S.mode] ?? S.mode;
  $("modeBtn").classList.toggle("full", S.mode === "full");
  $("modeBtn").title = `权限模式：${(S.modes.find((m) => m.id === S.mode) || {}).label || S.mode}`;
  const mm = $("modeMenu");
  mm.textContent = "";
  for (const m of S.modes) {
    const b = el("button");
    b.type = "button"; b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", String(m.id === S.mode));
    const t = el("span"); t.append(MODE_NAME[m.id] ?? m.id, el("span", "sub", m.label));
    b.append(icon("shield", 16), t);
    if (m.id === S.mode) b.append(icon("check", 16, "tick"));
    b.onclick = () => { closeMenus(); command("setMode", m.id, S.session.id).catch(() => {}); };
    mm.appendChild(b);
  }

  const lf = $("langfuse");
  const lfSession = $("langfuseSession");
  lf.hidden = !S.traceBase || !S.traceUp;
  lfSession.hidden = !S.traceBase || !S.traceUp || !S.session.messages;
  if (S.traceBase) {
    const sessions = S.traceBase.replace(/traces\/$/, "sessions");
    lf.href = sessions;
    lfSession.href = `${sessions}/${encodeURIComponent(S.traceSession)}`;
    $("langfuseLabel").textContent = "全部会话追踪";
  }
  $("workspaceName").textContent = /[\\/]workspaces[\\/][a-f0-9]{8}$/.test(S.root) ? "会话文件夹" : S.root.split(/[\\/]/).filter(Boolean).at(-1) || S.root;
  $("workspaceButton").title = S.root;
  $("workspaceButton").onclick = () => { closeMenus(); command("chooseWorkspace", S.session.id, false).catch(() => {}); };
  const sid = $("sessionId"), key = `${S.channel}:${S.session.id}`;
  if (sid.dataset.copied !== key) sid.textContent = S.session.id;
  sid.title = `会话编号 ${S.session.id}\nLangfuse 里的 session：${key}\n点一下复制会话编号`;
  sid.onclick = () => navigator.clipboard.writeText(S.session.id).then(() => {
    toast("已复制会话 ID");
    if (key !== S.channel + ":" + S.session.id) return;
    sid.textContent = "已复制"; sid.dataset.copied = key;
    setTimeout(() => { sid.textContent = S.session.id; delete sid.dataset.copied; }, 1200);
  }).catch(() => toast("复制失败，会话 ID 为 " + S.session.id));
  renderComposerExtras();
  renderBusy();

  $("taskCount").textContent = S.tasks.length || "";
  $("memCount").textContent = S.memory.length || "";
  if (changedPanel("apps", S.mcp)) renderApps();
  $("accountDot").hidden = !settings.attention();
  const briefChanged = changedPanel("brief", S.brief);
  if (briefChanged) renderBrief($("brief"), S.brief, { el, icon, stamp, call: command, draft: fillInput, openSettings: () => settings.open("brief"), toast });
  if (changedPanel("plan", [S.tasks, S.brief?.enabled]) || briefChanged) songs.updatePlan(S.tasks, S.brief?.enabled);
  $("skillCount").textContent = S.skills.list.length || "";
  if (settings.isOpen && changedPanel("settings", [S.profile,S.memory,S.memoryProvider,S.hindsight,S.brief, S.skills, S.engine, S.engines, S.mcp, S.root, S.session.id])) settings.render();
  if (!settings.isOpen) panelKeys.delete("settings");
  const nextTask = S.tasks.filter((t) => t.enabled && t.next).reduce((next, task) => !next || task.next < next.next ? task : next, null);
  $("computerNextTask").textContent = nextTask ? `${stamp(nextTask.next)} · ${nextTask.name}` : "暂无自动化";
  if (changedPanel("tasks", [S.tasks, S.waits])) drawTasks();
  if (changedPanel("memory", [S.memory, S.hindsight])) drawMemory();
  if (changedPanel("tools", [S.session.id, S.sessionTools])) drawTools();
}

function drawTasks() {
  const tasks = $("tasks");
  tasks.textContent = "";
  if (!S.tasks.length && !S.waits.length) emptyPane(tasks, "没有自动化", "可以说「每天 9 点提醒我看 todo」或「构建好了告诉我」");
  for (const w of S.waits) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, `等待：${w.label}`), el("div", "sub", `${w.kind} · 到 ${stamp(w.until)} 为止`));
    row.append(icon("clock", 16, "lead"), g);
    tasks.appendChild(row);
  }
  for (const t of S.tasks) {
    const row = el("div", "item");
    const g = el("div", "grow");
    const when = t.next && t.enabled ? stamp(t.next) : t.enabled ? "等 webhook" : "已暂停";
    g.append(el("div", null, t.name), el("div", "sub", `${when} · ${t.repeat}${t.runs ? ` · 跑过 ${t.runs} 次` : ""}`));
    g.title = t.prompt;
    const b = el("button", "chip", "删除"); b.type = "button";
    b.onclick = () => command("cancelTask", t.id).catch(() => {});
    row.append(icon("calendar-clock", 16, "lead"), g, b);
    tasks.appendChild(row);
  }
}

function drawMemory() {
  const mem = $("memory");
  mem.textContent = "";
  const manage = el("button","item","个人资料与记忆  ↗");
  manage.onclick = () => settings.open("personal");
  mem.append(manage);
  if (!S.memory.length) emptyPane(mem, "暂无记忆", S.hindsight || "记忆已关闭");
  for (const f of S.memory) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", null, f.text), el("div", "sub", [f.topic, f.date].filter(Boolean).join(" · ")));
    row.append(icon("brain", 16, "lead"), g);
    mem.appendChild(row);
  }
}

function drawTools() {
  const n = new Set(S.sessionTools.catalog.filter((t) => t.enabled).map((t) => t.source)).size;
  $("toolsName").textContent = n ? `应用 · ${n}` : "工具";
  $("sessionTools").title = `这段对话可用的应用 · ${n} 个`;
  renderSessionTools({ box: $("tools"), state: S, el, mark: appMark, save: (change, id) => command("setSessionTools", change, id) });
}

function renderBusy() {
  const engine = S.engines.find((e) => e.id === S.engine);
  const available = !!engine?.available;
  input.disabled = !available;
  syncSend();
  for (const starter of $("starters").children) starter.disabled = !available;
  input.placeholder = available ? songs.workspace.hasScreenshot() ? "关于这张截图…" : app.classList.contains("has-doc") ? "关于这份资料…" : app.classList.contains("has-song") ? "关于这首曲子…" : "发消息、粘贴链接或 @ 引用…" : "先把 AI 接上";
  const key = available ? "" : `${engine?.id}:${engine?.state}:${!!engine?.signIn}`;
  if (key !== setupShown) {
    setupShown = key;
    $("setupSlot").replaceChildren(...(!available && engine ? [setupPane(engine)] : []));
    hydrateIcons($("setupSlot"));
  }
  const queued = S.workerBusy && !S.busy;
  const send = $("send");
  send.replaceChildren(icon(queued ? "clock" : "arrow-up", 17));
  send.title = queued ? "排队发送" : S.busy ? "补充消息，无法插话时排队" : "发送（Enter）";
  send.setAttribute("aria-label", send.title);
  $("stopQuick").hidden = !S.busy;
  $("modeControl").hidden = S.driver !== "pi";
}

// ── 事件 ───────────────────────────────────────────────────────

function onSnapshot(snap) {
  const switched = sessionShown !== snap.session.id;
  // 离开一段什么都没有的新对话，就不留空标签
  const blank = switched && sessionShown && S && !S.session.messages && !S.busy && !S.queued.length && !input.value.trim()
    && !attachments.get(sessionShown)?.length && !songs.workspace.peek(sessionShown).length && sessionShown;
  $("preparing").hidden = !preparations.has(snap.session.id);
  if (switched && sessionShown) drafts.set(sessionShown, input.value);
  S = snap;
  chatTabs.update(snap.session.id, [...matches, ...snap.sessions]);
  if (blank) chatTabs.forget(blank);
  const launch = $("launch");
  if (launch) {
    launch.remove();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      app.animate([{opacity:.55},{opacity:1}], {duration:210,easing:"ease-out"});
    }
  }
  $("profileHint").hidden = !S.profile || Object.values(S.profile).some(v => String(v || "").trim()) || !!localStorage.getItem("komo.profileDismissed");
  renderSide();
  if (switched) {
    if (sessionShown) { closeMenus(); setPanel(false, false); }
    sessionShown = S.session.id;
    follow = true;
    renderHistory();
    songs.onSession(sessionShown);
    input.value = drafts.get(sessionShown) || "";
    grow();
  }
  renderQueue();
  if (!S.busy) {
    for (const group of log.querySelectorAll(".run[hidden]")) group.hidden = false;
    setActivity(null);
  }
}

function renderQueue() {
  renderOutbox({
    state: S, log, rows: queuedBubbles, el, append, userBubble,
    open: (id) => command("openSession", id),
    cancel: (sendId, sessionId) => command("cancelSend", sendId, sessionId),
    retry: async (turnId, sessionId) => {
      const said = S.reviews.find(r => r.turnId === turnId)?.text;
      await command("retry", turnId, sessionId);
      if (sessionId !== S.session.id) return;
      // 重试会重新显示这条提问，旧的那一轮收掉
      let row = [...log.querySelectorAll(".msg.me:not(.queued)")].findLast(r => r.raw === said && !r.dataset.send);
      while (row) {
        const next = row.nextElementSibling;
        row.remove();
        row = next && !next.matches(".msg.me, .turn-review, .presence, .conversation-time") ? next : null;
      }
    },
    review: (turnId, sessionId) => command("review", turnId, sessionId),
    draft: (text) => { input.value = [input.value, text].filter(Boolean).join("\n"); grow(); input.focus(); },
  });
  setEmpty();
}

function ensureTurnText() {
  if (!turn.textNode) { turn.textNode = botBubble(null, Date.now()).querySelector(".bubble"); turn.raw = ""; }
  return turn.textNode;
}
function closeText() {
  if (!turn?.textNode) return;
  renderStreamText();
  hydrate(turn.textNode, fileHost);
  replyActions(turn.textNode.parentNode, turn.raw, Date.now());
  turn.textNode = null;
}
function renderStreamText() {
  if (turn.rendered === turn.raw && turn.renderedNode === turn.textNode) return;
  turn.textNode.innerHTML = md(turn.raw);
  turn.rendered = turn.raw;
  turn.renderedNode = turn.textNode;
}
let paintPending = false;
function paintText() {
  if (paintPending) return;
  paintPending = true;
  const owner = turn;
  const draw = () => requestAnimationFrame(() => {
    paintPending = false;
    if (owner !== turn) { if (turn?.textNode) paintText(); return; }
    if (!turn || !turn.textNode) return;
    renderStreamText();
  });
  if (owner.raw.length > 2500) setTimeout(draw, 65); else draw();
}

function onEvent(e, replay = false) {
  if (!replay && e.sessionId !== S?.session.id) return;
  switch (e.type) {
    case "input": {
      // 发送时先显示排队状态；收件箱取出消息时解除标记。
      const mine = queuedBubbles.splice(0, e.merged);
      if (mine.length) mine.forEach(settleQueued);
      else userBubble(e.text, false, Date.now());
      if (e.merged > 1) sys("", "merge", `合并了排队的 ${e.merged} 条消息，作为一轮处理`);
      return;
    }
    case "thinking":
      if (steps.some(s => s.running)) toolActivity();
      else if (e.delta) setActivity("正在思考");
      return;
    case "turn_start":

      live.since = Date.now(); live.steps = 0;
      if (e.kind === "task" && e.due) {
        sys("task", "zap", `${e.due.task.id.startsWith("w") ? "等待" : "自动化"} ${e.due.task.id} · ${e.due.task.name ?? e.due.task.prompt}${e.due.late >= 2 ? ` · 晚了 ${e.due.late} 分钟` : ""}`);
      } else if (e.kind === "task" && e.note) sys("task", "zap", `${e.note} · ${e.user.split("\n")[1] ?? e.user}`.slice(0, 200));
      turn = { textNode: null, raw: "" };
      setActivity("等待回复");
      return;
    case "status": setActivity(e.label || (turn && !steps.some((step) => step.running) ? "等待回复" : null)); return;
    case "text":
      if (!turn) turn = { textNode: null, raw: "" };
      ensureTurnText();
      turn.raw = (e.replace ? "" : turn.raw) + e.delta;
      if (steps.some(s => s.running)) toolActivity();
      else setActivity(null);
      paintText();
      return;
    case "tool_start": {
      closeText();
      const s = { startedAt: replay ? null : Date.now(), id: e.id, name: e.name, args: e.args, ok: true, output: "", running: true, phase: "preparing" };
      steps.push(s); toolNode(s, true);
      live.steps++;
      toolActivity();
      if (follow) select(steps.length - 1); else select(current);
      return;
    }
    case "tool_running": {
      const step = steps.findLast((s) => s.id === e.id && s.running);
      if (step) {
        step.phase = "running";
        paintTool(step);
        toolActivity();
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
      live.card?.add(s, stepPhrase(s.name, s.args));
      if (steps[current] === s) select(current); else $("screen").querySelector(".live-dot").hidden = !steps.some((x) => x.running);
      toolActivity();
      const f = fileOf(s.args);
      if (f && !replay && tabNow === "files") { loadFiles(); if (previewing === f) preview(f); }
      return;
    }
    case "approval": {
      if (!replay) { songs.workspace.notes.close(); songs.drawer.show(true, false); }
      closeText();
      const card = approvalCard(e);
      if (card._step) {
        card._step.phase = "approval";
        paintTool(card._step);
        if (steps[current] === card._step) select(current);
      }
      setActivity("等你确认");
      return;
    }
    case "approval_done": approvalDone(e.id, e.answer); toolActivity(); return;
    case "turn_end":
      for (const step of steps.filter(s => s.running)) {
        Object.assign(step, {running:false, ok:false, phase:"ended", output:e.error || "执行已结束，未收到结果"});
        paintTool(step);
      }
      $("screen").querySelector(".live-dot").hidden = true;
      for (const group of log.querySelectorAll(".run")) if (group._live && !group._touched) { group._live = false; group.hidden = false; openRun(group, false); }
      closeText();
      setActivity(null);
      live.since = 0; live.steps = 0;
      if (e.error) sys("err", "alert", `[${e.stop}] ${e.error}`);
      else if (e.stop === "aborted") sys("", "ban", "本轮已停止");
      statsLine(e);
      turn = null;
      return;
    case "compact":
      if (e.result.status === "done") sys("", "fold", "已自动压缩较早的对话");
      return;
    case "skill": skillNote(e); return;
    case "error": sys("err", "alert", e.message); return;
  }
}

// ── 输入、菜单、按钮 ───────────────────────────────────────────

const input = $("input");
function syncSend() {
  $("send").disabled = input.disabled || (!input.value.trim() && !attachments.get(S?.session.id)?.length && !songs.workspace.hasScreenshot());
}
const nativeGrow = CSS.supports("field-sizing", "content");
const grow = () => {
  if (!nativeGrow) {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 144)}px`;
  }
  syncSend();
};
input.addEventListener("input", grow);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); }
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const files = attachments.get(S?.session.id) ?? [];
  const typed = input.value.trim();
  if ((!typed && !files.length && !songs.workspace.hasScreenshot()) || !S || input.disabled) return;
  const sessionId = S.session.id;
  if (preparations.has(sessionId)) return toast("正在准备上一条消息");
  let refs;
  try { refs = typed.startsWith("/") || isVideoLink(typed) ? [] : songs.workspace.capture(); }
  catch (error) { toast(error.message); return; }
  const original = input.value;
  const message = typed || (songs.workspace.hasScreenshot() ? "讲讲截图里的内容。" : "请看附件。");
  attachments.delete(S.session.id); renderAttachments();
  input.value = ""; grow();
  // 几个和命令行一样的斜杠命令
  if (typed === "/new") return command("newSession").catch(() => {});
  if (typed.startsWith("/mode ")) return command("setMode", typed.slice(6).trim(), S.session.id).catch(() => {});
  // 单独一个链接：马上开始扒，助手随后接着说；它再调用扒谱工具时用的是同一首
  if (isVideoLink(typed)) songs.link(typed, sessionId).catch((error) => toast(error.message));
  try {
    if (refs.length) {
      preparations.add(sessionId);
      $("preparing").hidden = S.session.id !== sessionId;
      $("preparing").textContent = refs.some(r => r.pages) ? "正在渲染谱面…" : "正在整理引用…";
    }
    if (songs.workspace.active()?.song) await songs.report();
    const context = await songs.workspace.prepare(refs, sessionId, typed);
    const paths = [...context.files, ...files.map(f => f.path)];
    const text = message + context.suffix + (paths.length ? ATTACH_HEAD + paths.map(path => "- " + path).join("\n") : "");
    await submitOnce(sessionId, text, (sendId) => command("send", text, sessionId, sendId));
    songs.workspace.sent(refs);
    if (S.session.id === sessionId) scrollDown();
  } catch (error) {
    if (refs.length) toast(error.message);
    if (files.length) {
      attachments.set(sessionId, [...files, ...(attachments.get(sessionId) || [])]);
      if (S.session.id === sessionId) renderAttachments();
    }
    if (S.session.id !== sessionId) {
      if (!drafts.get(sessionId)) drafts.set(sessionId, original);
    } else if (!input.value) {
      input.value = original;
      grow();
    }
  } finally {
    preparations.delete(sessionId);
    $("preparing").hidden = !preparations.has(S.session.id);
  }
});

/** 放进输入框，等人改完再发 */
function fillInput(text) {
  songs.drawer.show(true, false);
  input.value = input.value ? `${input.value}\n${text}` : text;
  grow();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// 悬停或键盘聚焦先预览，点击只填入草稿。
const STARTERS = [
  ["music", "找演奏视频", "帮我在 YouTube 找吉他演奏视频，先列出候选："],
  ["activity", "安排今天", "结合我的待办和已有安排，帮我规划今天，标出需要我确认的时间。"],
  ["bell", "练琴提醒", "每天晚上 8 点提醒我练琴 20 分钟，从我扒过的歌里挑几小节。"],
  ["calendar-clock", "每日简报", "每天早上 8 点给我一份简报，看我的 todo.md，告诉我今天有什么要紧的。"],
  ["brain", "记住偏好", "请记住我的偏好："],
];
const starterPreview = $("starterPreview");
for (const [ic, title, prompt] of STARTERS) {
  const b = el("button", "starter", title);
  b.type = "button";
  b.prepend(icon(ic, 15));
  b.setAttribute("aria-description", prompt);
  b.onpointerenter = b.onfocus = () => { if (!b.disabled) starterPreview.textContent = prompt; };
  b.onpointerleave = b.onblur = () => { starterPreview.textContent = ""; };
  b.onclick = () => {
    starterPreview.textContent = "";
    fillInput(prompt);
  };
  $("starters").appendChild(b);
}

function closeMenus() {
  document.querySelectorAll(".menu").forEach((menu) => { menu.hidden = true; });
  $("ctxRing").setAttribute("aria-expanded", "false");
  document.querySelectorAll("[aria-haspopup=menu]").forEach((button) => button.setAttribute("aria-expanded", "false"));
}
function toggleMenu(id, button) {
  const menu = $(id);
  const open = menu.hidden;
  closeMenus();
  menu.hidden = !open;
  button.setAttribute("aria-expanded", open);
}
$("modelButton").onclick = (e) => {
  e.stopPropagation();
  modelPage = "main";
  if ($("modelMenu").hidden && S) renderModelMenu();
  toggleMenu("modelMenu", e.currentTarget);
};
/** 分屏里换对话，保留旁边的资料。草稿仍属于原对话。 */
async function pickSession(id) {
  closeMenus();
  const from = S.session.id;
  if (id === from) return;
  try {
    await songs.workspace.converse(id);
    input.focus();
  } catch (error) { toast(error.message); }
}
function renderSessionPicker() {
  const menu = $("sessionPicker"), query = el("input", "pick-search"), list = el("div", "pick-list");
  query.type = "search";
  query.placeholder = "搜索对话";
  query.setAttribute("aria-label", "搜索对话");
  const draw = () => {
    const q = query.value.trim().toLowerCase();
    const shown = S.sessions.filter(s => !q || (s.title || "").toLowerCase().includes(q) || s.id.includes(q));
    list.replaceChildren(...shown.map(s => {
      const on = s.id === S.session.id;
      const row = menuRow("", [el("span", "pick-name", s.title || "新会话"),
        on ? icon("check", 14, "mm-tick") : el("span", "menu-n", sessionStatus[s.status] || stamp(s.mtime).split(" ").at(-1))], () => void pickSession(s.id));
      row.title = [s.title, s.excerpt].filter(Boolean).join("\n");
      if (on) row.setAttribute("aria-current", "true");
      return row;
    }));
    if (!shown.length) list.append(el("div", "mention-none", q ? "没有找到" : "还没有别的对话"));
  };
  query.oninput = draw;
  menu.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "Enter" && event.target === query) { event.preventDefault(); list.querySelector("button")?.click(); return; }
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const items = [query, ...menu.querySelectorAll("button")];
    items[(items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  };
  draw();
  menu.replaceChildren(query, menuRow("", [icon("square-pen", 15), el("span", null, "新对话")], () => void pickSession()), el("div", "menu-sep"), list);
}
$("sessionPick").onclick = $("pillThread").onclick = (e) => {
  e.stopPropagation();
  if (!S) return;
  if ($("sessionPicker").hidden) renderSessionPicker();
  toggleMenu("sessionPicker", $("sessionPick"));
  $("sessionPicker").querySelector("input")?.focus();
};
$("sessionTools").onclick = () => { closeMenus(); openPanel("tools"); };
$("modeBtn").onclick = (e) => { e.stopPropagation(); toggleMenu("modeMenu", e.currentTarget); };
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenus(); });

const newSession = async () => {
  if (!S) return;
  try {
    await command("newSession");
    showConversation();
    input.focus();
  } catch {}
};
$("new").onclick = $("tabAdd").onclick = newSession;
$("stopQuick").onclick = async () => {
  closeMenus();
  if (!S?.busy || $("stopQuick").disabled) return;
  const id = S.session.id;
  $("stopQuick").disabled = true;
  setActivity("正在停止");
  try { await command("stop", id, S.activeTurnId); }
  catch { if (id === S.session.id && S.busy) toolActivity(); }
  finally { $("stopQuick").disabled = false; }
};
let notifications = false;
async function setNotifications(enabled) {
  notifications = await command("setNotifications", enabled);
  store.set("notifications", notifications ? "1" : "0");
  if (enabled && !notifications) toast("这台电脑不支持系统通知");
}
function closePanel() {
  setPanel(false);
  (panelOpener?.getClientRects().length ? panelOpener : $("screen")).focus();
}
function toggleComputer(event) {
  if (!app.classList.contains("panel-closed")) return closePanel();
  panelOpener = event.currentTarget;
  openPanel("home");
  renderComputerPreview();
  document.querySelector(steps.length ? ".computer-action" : ".computer-link").focus();
}
$("screen").onclick = toggleComputer;
$("profileOpen").onclick = () => settings.open("personal");
$("profileDismiss").onclick = () => {
  localStorage.setItem("komo.profileDismissed","1");
  $("profileHint").hidden = true;
};
$("homeNotes").onclick = () => songs.workspace.notes.toggle();
$("mentionBtn").onclick = () => {
  input.focus();
  input.setRangeText("@", input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new Event("input"));
};
$("panelClose").onclick = closePanel;
$("panelBack").onclick = () => {
  switchTab("home");
  renderComputerPreview();
  document.querySelector(steps.length ? ".computer-action" : ".computer-link").focus();
};
$("libraryToggle").onclick = () => transition(() => $("sideToggle").click());
$("sideToggle").onclick = () => setSide(app.classList.contains("side-closed"));
const search = $("search");
let matches = [], searchState = "", searchTimer, generation = 0;
function filterSidebar() {
  const q = search.value.trim(), request = ++generation;
  clearTimeout(searchTimer);
  matches = [];
  searchState = q ? "正在搜正文…" : "";
  if (S) renderSessions();
  songs.drawList();
  if (!q) return;
  searchTimer = setTimeout(async () => {
    try {
      const rows = await ask("searchSessions", q);
      if (request !== generation) return;
      matches = rows;
      searchState = "";
    } catch {
      if (request !== generation) return;
      searchState = "搜索正文失败";
    }
    if (S) renderSessions();
  }, 140);
}
search.addEventListener("input", filterSidebar);
search.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  const first = $("songs").querySelector(".row") ?? $("sessions").querySelector(".row");
  if (event.key === "Enter" && search.value.trim() && first) {
    first.click();
    input.focus();
  }
  else if (event.key === "ArrowDown") first?.focus();
  else if (event.key === "Escape" && search.value) {
    event.preventDefault();
    event.stopPropagation();
    search.value = "";
    filterSidebar();
  }
});
document.querySelectorAll("#panel button[data-tab]").forEach((b) => {
  b.onclick = () => { switchTab(b.dataset.tab); $("panelBack").focus(); };
});
document.querySelectorAll("#accountMenu [data-open]").forEach((b) => {
  b.onclick = () => {
    closeMenus();
    panelOpener = $("account");
    openPanel(b.dataset.open);
    $("panelBack").focus();
  };
});
document.querySelectorAll("[data-settings]").forEach((b) => {
  b.addEventListener("click", () => { closeMenus(); settings.open(b.dataset.settings); });
});
$("account").onclick = (e) => { e.stopPropagation(); toggleMenu("accountMenu", e.currentTarget); };
$("connectApps").onclick = () => settings.open("mcp");
$("prev").onclick = () => { if (current > 0) { follow = false; select(current - 1); } };
$("next").onclick = () => { const next = current + 1; follow = next === steps.length - 1; select(next); };
$("scrub").oninput = (e) => { follow = Number(e.target.value) === steps.length - 1; select(Number(e.target.value)); };
$("live").onclick = () => { follow = true; select(steps.length - 1); };

document.addEventListener("keydown", (e) => {
  if ($("renameDialog").open || $("captureOverlay").open) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key === ",") { e.preventDefault(); settings.isOpen ? settings.close() : settings.open(); return; }
  if (settings.isOpen) return;
  if (e.isComposing || (e.key === "Escape" && document.querySelector(":popover-open"))) return;
  if (!$("notesPane").hidden && (e.key === "Escape" || (mod && (e.key.toLowerCase() === "w" || (e.key.toLowerCase() === "e" && !app.classList.contains("has-song")))))) {
    e.preventDefault();
    songs.workspace.notes.close();
    return;
  }
  if (mod && e.shiftKey && e.code === "KeyS") { e.preventDefault(); $("captureArea").click(); return; }
  if (!$("panel").hidden && (e.key === "Escape" || (mod && ["w","e"].includes(e.key.toLowerCase())))) {
    e.preventDefault();
    closePanel();
    if (e.key.toLowerCase() === "e" && app.classList.contains("has-song")) songs.drawer.show(true);
    return;
  }
  if (mod && e.key.toLowerCase() === "e" && app.classList.contains("has-song")) {
    e.preventDefault(); songs.drawer.toggle(); return;
  }
  if (mod && e.shiftKey && e.code === "KeyT") { e.preventDefault(); void songs.workspace.reopen(); return; }
  if (mod && ["o","t"].includes(e.key.toLowerCase())) { e.preventDefault(); $("openStudy").click(); }
  else if (mod && e.key.toLowerCase() === "w") {
    e.preventDefault();
    if (songs.workspace.active()) songs.workspace.close();
    else void chatTabs.close();
  }
  else if (mod && e.key.toLowerCase() === "n") { e.preventDefault(); newSession(); }
  else if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); setSide(true); $("search").focus(); }
  else if (mod && e.key === "\\") { e.preventDefault(); setSide(app.classList.contains("side-closed")); }
  else if (e.key === "Escape") {
    if (document.querySelector(".menu:not([hidden])")) closeMenus();
    else if (narrow.matches && !app.classList.contains("side-closed")) setSide(false);
  }
});

// 鼠标点过就不画焦点圈，按键盘时再画（照 OpenMausBot 的 data-pointer-used）
document.addEventListener("pointerdown", () => { document.documentElement.dataset.pointerUsed = ""; }, true);
document.addEventListener("keydown", (e) => { if (e.key === "Tab") delete document.documentElement.dataset.pointerUsed; }, true);

// ── 提示条（带撤销）：左下角，6 秒后自己消失，新的顶掉旧的 ─────────
let toastTimer = 0;
function toast(text, action) {
  const box = $("toast");
  box.replaceChildren(el("span", null, text));
  if (action) {
    const b = el("button", "toast-action", action.label);
    b.type = "button";
    b.onclick = () => { box.hidden = true; action.run(); };
    box.append(b);
  }
  box.hidden = false;
  box.classList.remove("in"); void box.offsetWidth; box.classList.add("in");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
}

// ── 侧栏底部「连接应用」：接上的 MCP 服务的小图标 ──────────────
function renderApps() {
  const own = (S.mcp ?? []);
  const live = own.filter((m) => m.status === "connected");
  const logos = $("appLogos");
  logos.replaceChildren(...(live.length ? live : own).slice(0, 3).map((m, i) => {
    const brand = appMark(m.name, 14);
    const t = el("span", `app-logo t${i}${brand ? " brand" : ""}`, brand ? null : m.name[0].toUpperCase());
    if (brand) t.append(brand);
    return t;
  }));
  if (!own.length) logos.append(icon("puzzle", 15));
  const failed = own.some((m) => m.status === "failed");
  $("appsLabel").textContent = live.length ? `应用 · ${live.length}` : "连接应用";
  $("connectApps").classList.toggle("warn", failed);
}

let setupShown = null;
const settings = createSettings({
  desktop, icon, el, toast, platform: desktop.platform,
  snapshot: () => S, stamp, draft: fillInput,
  openSource: id => { showConversation(); command("openSession",id).catch(() => {}); },
  hydrate: hydrateIcons,
  appearance: { get: () => store.get("skin", "daylight"), set: setAppearance },
  notifications: { get: () => notifications, set: (on) => setNotifications(on).catch(() => {}) },
});
$("settingsKey").textContent = `${modifier},`;


select(-1);
switchTab(tabNow);
// ── 附件、工作目录、上下文用量（输入框上的三件小东西） ──────────────
/** 附件在消息里的写法：模型看到的是绝对路径，气泡里画成小卡片 */
const ATTACH_HEAD = "\n\n[attached files]\n";
const attachments = new Map();
const kb = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function renderAttachments() {
  const list = $("attachList");
  const files = S ? attachments.get(S.session.id) ?? [] : [];
  list.textContent = "";
  list.hidden = !files.length;
  syncSend();
  for (const f of files) {
    const chip = el("span", "attach-chip");
    const x = el("button", "attach-x"); x.type = "button"; x.title = "移除"; x.setAttribute("aria-label", `移除 ${f.name}`); x.append(icon("x", 12));
    x.onclick = () => { attachments.set(S.session.id, files.filter((g) => g !== f)); renderAttachments(); };
    chip.append(icon("file", 14), el("span", "attach-name", f.name), el("span", "attach-size", kb(f.size)));
    if (S.session.messages) {
      const move = el("button", "attach-x"); move.type = "button"; move.title = "用它开新对话"; move.setAttribute("aria-label", `用 ${f.name} 开新对话`); move.append(icon("square-pen", 12));
      move.onclick = async () => {
        const from = S.session.id;
        try {
          const id = await songs.workspace.room(true);
          attachments.set(from, (attachments.get(from) ?? []).filter((g) => g !== f));
          attachments.set(id, [f]);
          renderAttachments();
          input.focus();
        } catch (error) { toast(error.message); }
      };
      chip.append(move);
    }
    chip.append(x);
    list.append(chip);
  }
}
function attach(action, ...args) {
  const id = S.session.id;
  command(action, ...args, id).then((added) => addAttachments(added, id, action)).catch(() => {});
}
function addAttachments(added, id, action) {
  const docs = added.files.filter(f => readable(f.name) && (action !== "chooseFiles" || !/\.txt$/i.test(f.name)));
  for (const [i, song] of added.songs.entries()) void songs.added(song, id, !docs.length && i === added.songs.length - 1);
  docs.forEach((f, i) => songs.workspace.documentTab(f, id, i === docs.length - 1));
  added = added.files.filter(f => !docs.includes(f));
  if (!added.length) return;
  attachments.set(id, [...(attachments.get(id) ?? []), ...added].slice(0, 10));
  if (S.session.id === id) { songs.drawer.show(true, false); renderAttachments(); input.focus(); }
}
$("homeScore").onclick = () => $("openStudy").click();
$("homeVideo").onclick = () => $("addSong").click();
$("openStudy").onclick = async () => { try { await bring(await command("chooseStudy")); } catch {} };
/** 打开资料：当前对话还空着就用它，否则新开一个 */
async function bring(paths) {
  if (!paths.length) return;
  await songs.workspace.room();
  showConversation();
  attach("attach", paths);
}
$("addSong").onclick = () => attach("chooseVideo");
$("attachBtn").onclick = () => attach("chooseFiles");
app.addEventListener("dragover", e => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
app.addEventListener("drop", e => {
  if (e.defaultPrevented) return;
  const paths = [...e.dataTransfer.files].map(f => desktop.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  e.preventDefault();
  // 拖到输入框是附加到这段对话，拖到别处是打开资料
  if (!e.target.closest("#dock") && paths.some(readable)) bring(paths).catch(error => toast(error.message));
  else attach("attach", paths);
});
const dock = $("dock");
dock.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); dock.classList.add("dropping"); } });
dock.addEventListener("dragleave", (e) => { if (!dock.contains(e.relatedTarget)) dock.classList.remove("dropping"); });
dock.addEventListener("drop", () => dock.classList.remove("dropping"));
input.addEventListener("paste", (e) => {
  const paths = [...(e.clipboardData?.files ?? [])].map((f) => desktop.pathForFile(f)).filter(Boolean);
  if (!paths.length) return;
  e.preventDefault();
  attach("attach", paths);
});

$("folderChip").onclick = () => command("chooseWorkspace", S.session.id, false).catch(() => {});

const CTX_PARTS = { messages: "var(--accent)", mcp: "#e8743b", tools: "#4bb89a", system: "#e5a93a", memory: "var(--ink-3)" };
function renderComposerExtras() {
  renderAttachments();
  const name = S.root.split(/[\\/]/).filter(Boolean).at(-1) || S.root;
  const own = /[\\/]workspaces[\\/][a-f0-9]{8}$/.test(S.root);
  $("folderName").textContent = own ? "会话文件夹" : name;
  $("folderChip").title = `工作目录：${S.root}\n点一下换一个文件夹；读写文件、运行命令都从这里开始`;
  if (own) $("folderChip").title += "\n也可以选择已有项目文件夹";

  const c = S.context;
  const pct = Math.min(100, Math.round((c.used / c.limit) * 100));
  const ring = $("ctxRing");
  const r = 7, len = 2 * Math.PI * r;
  const tone = c.used >= c.compactAt ? "var(--warning)" : "var(--ink-2)";
  ring.innerHTML = `<svg viewBox="0 0 18 18" width="22" height="22" aria-hidden="true"><circle cx="9" cy="9" r="${r}" fill="none" stroke="var(--ink-a10)" stroke-width="1.6"/><circle cx="9" cy="9" r="${r}" fill="none" stroke="${tone}" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="${(len * Math.max(pct, 1)) / 100} ${len}" transform="rotate(-90 9 9)"/><text x="9" y="9" text-anchor="middle" dominant-baseline="central" font-size="6.2" font-weight="600" fill="${tone}">${pct}</text></svg>`;
  ring.setAttribute("aria-label", `上下文已用 ${pct}%`);
  ring.title = `上下文 ${pct}% · ${fmtTokens(c.used)} / ${fmtTokens(c.limit)}`;
  if (!$("ctxPanel").hidden) renderContextPanel();
}

function fitContextPanel() {
  const top = $("ctxRing").getBoundingClientRect().top;
  $("ctxPanel").style.maxHeight = `${Math.max(100, top - document.querySelector(".chat-head").getBoundingClientRect().bottom - 16)}px`;
}
window.addEventListener("resize", () => { if (!$("ctxPanel").hidden) fitContextPanel(); });
function renderContextPanel() {
  fitContextPanel();
  const c = S.context, panel = $("ctxPanel");
  const pct = (n) => `${((n / c.limit) * 100).toFixed(1)}%`;
  panel.textContent = "";
  panel.append(el("div", "ctx-title", "上下文"));
  const head = el("div", "ctx-head");
  head.append(el("span", "ctx-used", `${Math.round((c.used / c.limit) * 100)}% 已用`), el("span", "ctx-total", `${fmtTokens(c.used)} / ${fmtTokens(c.limit)}`));
  const bar = el("div", "ctx-bar");
  for (const p of c.parts) if (p.tokens > 0) { const seg = el("span"); seg.style.width = pct(p.tokens); seg.style.background = CTX_PARTS[p.id]; bar.append(seg); }
  const mark = el("span", "ctx-mark"); mark.style.left = pct(c.compactAt); mark.title = `到 ${fmtTokens(c.compactAt)} 自动压缩`; bar.append(mark);
  panel.append(head, bar, el("div", "ctx-note", `用到 ${fmtTokens(c.compactAt)} 时会自动压缩较早的消息，保留最近几轮原文。${c.compacted ? "本次对话已压缩过。" : ""}`));
  const rows = el("div", "ctx-rows");
  const row = (color, label, tokens, extra) => {
    const r = el("div", "ctx-row");
    const sw = el("span", "ctx-swatch"); sw.style.background = color;
    r.append(sw, el("span", "ctx-label", label), el("span", "ctx-num", fmtTokens(tokens)), el("span", "ctx-pct", extra ?? pct(tokens)));
    rows.append(r);
  };
  for (const p of c.parts) row(CTX_PARTS[p.id], p.label + (p.id === "mcp" ? `（${c.mcpTools} 个）` : p.id === "tools" ? `（${c.tools - c.mcpTools} 个）` : ""), p.tokens);
  row("var(--ink-a10)", "空余", Math.max(0, c.limit - c.used));
  rows.append(el("div", "ctx-sep"));
  row("transparent", "距离自动压缩", Math.max(0, c.compactAt - c.used), "");
  panel.append(rows);
  if (S.sessionTools.listed.includes("find_tool")) panel.append(el("div", "ctx-note", "应用工具按需查找。这里只计算 find_tool 和 use_tool 的用量。"));
  if (c.estimated) panel.append(el("div", "ctx-note", c.engine === "pi" ? "还没有模型回复过，数字是估的。" : "这个引擎自己管上下文，这里按 Komo 送过去的内容估算。"));
  const foot = el("div", "ctx-foot");
  const seen = el("button", "s-btn secondary", "模型看到的内容"); seen.type = "button";
  seen.onclick = () => renderPromptView().catch(() => {});
  foot.append(seen);
  panel.append(foot);
}

async function renderPromptView() {
  const id = S.session.id;
  const parts = await command("promptView", id), panel = $("ctxPanel");
  if (S.session.id !== id || panel.hidden) return;
  panel.textContent = "";
  const back = el("button", "ctx-back", "‹ 上下文"); back.type = "button"; back.onclick = renderContextPanel;
  panel.append(back, el("div", "ctx-title", "模型看到的内容"),
    el("div", "ctx-note", S.driver === "pi" ? "按当前设置预览。发消息时还会带上对话历史，压缩过的部分会用摘要代替。" : "这里只展示 Komo 提供的内容。引擎自己的指令和工具不会出现在这里。"));
  const tools = parts.filter((p) => p.tool);
  for (const [label, group] of [
    ["系统提示词", parts.filter((p) => !p.tool && !p.changes)],
    ["消息前的 <context>", parts.filter((p) => p.changes)],
    [`直接提供的工具 · ${tools.length}`, tools],
  ]) {
    panel.append(el("div", "ctx-sub", label));
    if (group === tools) panel.append(el("div", "ctx-note", tools.some((t) => t.id === "find_tool")
      ? "点开工具查看参数。应用工具会先用 find_tool 查找，再用 use_tool 调用。" : "点开工具查看说明和参数。"));
    for (const p of group) {
      const d = el("details", "prompt-part"), sum = el("summary");
      sum.append(el("span", "ctx-label", p.label), el("span", "ctx-num", `${p.bytes} 字节`));
      d.append(sum, el("pre", "prompt-text", p.text));
      panel.append(d);
    }
  }
}
$("ctxRing").onclick = (e) => {
  e.stopPropagation();
  const panel = $("ctxPanel"), open = panel.hidden;
  closeMenus();
  panel.hidden = !open;
  $("ctxRing").setAttribute("aria-expanded", String(open));
  if (open) renderContextPanel();
};
$("ctxPanel").addEventListener("click", (e) => e.stopPropagation());


/** 谱面、曲谱列表；打开一首歌时把工具面板收起来，窗口不够宽就连侧栏一起收 */
const chatTabs = createChatTabs({
  $, el, icon, home: () => songs.workspace.talk(), closed: (id, title) => songs.workspace.closed(id, title), materials: id => songs.workspace.peek(id),
  unused: id => !drafts.get(id)?.trim() && !attachments.get(id)?.length && !preparations.has(id) && !S?.sessions.some(s => s.id === id),
  async switchTo(id) {
    if (id) await ask("openSession",id);
    else await ask("newSession");
    showConversation();
  },
  onError: error => toast(error.message),
});
const songs = createSongs({
  $, el, icon, toast, ask, draft: fillInput, sessionId: () => S?.session.id,
  makeRoom: () => { setPanel(false, false); if (innerWidth < 1200) setSide(false, false); },
  restoreRoom: () => { setSide(!narrow.matches && store.get("side", "1") === "1", false); restorePanel(); },
  contextChanged: renderBusy,
  conversation: { document: chatTabs.document, arrange: chatTabs.arrange, started: () => S.busy || S.session.messages > 0 || S.queued.length > 0, exists: id => S.sessions.some(s => s.id === id) },
});

const openLibrary = bindMusicTools({ $, el, ask, songs, bring, toast });

async function handleDesk({sessionId,request,action,args}) {
  try {
    // 做谱不看当前资料，切到别的对话也照样存进原来那段
    if (action==="create") return void await ask("deskReply",request,JSON.stringify(await songs.workspace.make(args,sessionId)));
    if (S?.session.id!==sessionId) throw Error("请切回发起请求的对话");
    const result = action==="library" ? await openLibrary(args.query) : await songs.workspace.inspect(action,args);
    if (!result || S?.session.id!==sessionId) throw Error("当前资料不可用或会话已切换");
    await ask("deskReply",request,action==="lines" ? result : JSON.stringify(result));
  } catch(e) { await ask("deskReply",request,null,e.message); }
}

desktop.connect((update) => {
  if (update.stopTuner) return $("tunerDialog").close();
  if (update.readerZoom) return $(update.readerZoom).click();
  if (update.openFiles) return void songs.ready.then(() => bring(update.openFiles).catch(error => toast(error.message)));
  if (update.song?.type==="desk") return void handleDesk(update.song).catch(e=>toast(e.message));
  if (update.song) return void songs.onEvent(update.song);
  if (update.snapshot) onSnapshot(update.snapshot);
  else onEvent(update.event);
});
if (store.get("notifications", "0") === "1") void setNotifications(true).catch(() => {});
void loadFiles();
