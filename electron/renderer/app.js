import { hydrate, icon } from "/icons.js";
import { barStart, beatAt, TabView, timeAt } from "/tab.js";

const { komo } = window, $ = (id) => document.getElementById(id);
const video = $("video");
let current = null, song = null, bars = null, digits = "", digitTimer;

hydrate();
document.documentElement.dataset.shell = komo.platform;
const dark = matchMedia("(prefers-color-scheme: dark)");
const skin = () => { document.documentElement.dataset.skin = dark.matches ? "midnight" : "daylight"; };
dark.addEventListener("change", skin); skin();

let toastTimer;
function toast(text) { $("toast").textContent = text; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3500); }
const act = (name, ...args) => komo.call(name, ...args).catch((e) => { toast(e.message); });
const make = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const tab = new TabView($("tab"), {
  seek: (time) => { video.currentTime = time; },
  pick: (bar, extend) => setBars(extend && bars ? { from: Math.min(bars.from, bar), to: Math.max(bars.to, bar) } : bars?.from === bar && bars.to === bar ? null : { from: bar, to: bar }),
});

function setBars(next) {
  bars = next;
  tab.range(bars);
  const label = bars && (bars.from === bars.to ? `第 ${bars.from} 小节` : `第 ${bars.from}–${bars.to} 小节`);
  $("loop").hidden = $("scope").hidden = !bars;
  if (bars) { $("loop").textContent = `循环${label} ×`; $("scope").textContent = `${label} ×`; $("scope").title = "提问会附上这几小节的声音；点一下取消"; }
}

let all = [];
async function songs() { all = await komo.call("list"); drawSongs(); }
function drawSongs() {
  const q = $("search").value.trim().toLowerCase(), list = all.filter((s) => s.title.toLowerCase().includes(q));
  $("songs").replaceChildren(...list.map((s) => {
    const entry = make("div", "session-entry"), row = make("button", s.id === current ? "row on" : "row"), text = make("span", "row-text");
    row.type = "button"; row.title = s.title; row.onclick = () => open(s.id);
    text.append(make("div", "row-name", s.title));
    row.append(text, s.busy || s.failed ? make("span", `row-dot ${s.busy ? "running" : "failed"}`) : make("span", "row-time", clock(s.duration ?? 0)));
    const trash = make("button", "session-trash");
    trash.type = "button"; trash.title = "删除"; trash.setAttribute("aria-label", `删除 ${s.title}`); trash.append(icon("trash", 15)); trash.onclick = () => remove(s.id);
    entry.append(row, trash);
    return entry;
  }));
  if (!list.length) $("songs").append(make("div", "side-empty", q ? "没有找到" : "还没有歌"));
}
async function remove(id) {
  if (!await act("remove", id)) return;
  if (id === current) home(); else songs();
}
function home() { video.pause(); current = null; song = null; setBars(null); draw(); songs(); $("input").focus(); }

async function open(id) {
  if (id !== current) { video.pause(); video.removeAttribute("src"); video.load(); tab.clear(); song = null; $("input").value = ""; }
  current = id;
  setBars(null);
  await Promise.all([refresh(), songs()]);
}

let busy = false, again = false;
async function refresh() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      const id = current, next = id && await komo.call("view", id);
      if (id !== current) { again = true; continue; }
      song = next || null;
      if (!song) current = null;
      draw();
    } while (again);
  } finally { busy = false; }
}

function draw() {
  $("app").classList.toggle("has-song", !!song);
  $("chat").classList.toggle("empty", !song);
  for (const id of ["stage", "undo", "copy", "chatToggle"]) $(id).hidden = !song;
  $("title").textContent = song?.title ?? "Komo"; $("facts").textContent = "";
  $("input").placeholder = song ? "问和弦、指法，或让我改谱" : "粘贴 YouTube 链接，或把视频拖进来";
  if (!song) { starters([["file", "选择视频文件", choose]]); sendState(); return; }
  const s = song.score;
  $("facts").textContent = s?.key ? [`${Math.round(s.bpm)} BPM`, s.key && `${s.beatsPerBar} 拍一小节`, s.key, s.key && (s.capo ? `变调夹 ${s.capo} 品` : "无变调夹")].filter(Boolean).join(" · ") : "";
  $("undo").disabled = !song.canUndo; $("copy").disabled = !s?.notes.length;
  if (song.hasVideo && !video.getAttribute("src")) video.src = `/video/${song.id}`;
  jobs(); messages();
  if (s) tab.draw(s); else tab.clear();
  tick();
}

function jobs() {
  const names = { video: song.source.kind === "youtube" ? "下载视频" : "导入视频", chords: "和弦", tab: "六线谱" };
  const all = Object.keys(names).map((k) => [names[k], song[k]]);
  const failed = all.some(([, j]) => j.state === "error"), running = all.some(([, j]) => j.state === "running");
  $("jobs").hidden = !failed && !running;
  $("jobs").replaceChildren(...all.filter(([, j]) => j.state !== "waiting").map(([name, j]) => {
    const text = j.state === "done" ? `${name} ✓` : j.state === "error" ? `${name}：${j.error}` : `${name}${j.progress ? ` ${Math.round(j.progress)}%` : "…"}`;
    return make("span", `job ${j.state}`, text);
  }));
  if (failed && !running) { const b = make("button", "text-btn", "重试"); b.type = "button"; b.onclick = () => act("retry", song.id); $("jobs").append(b); }
}

function messages() {
  const box = $("scroller"), low = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  $("log").replaceChildren(...song.chat.map((m) => {
    const el = make("div", `msg ${m.role === "user" ? "me" : "bot"}${m.error ? " bad" : ""}`);
    el.append(make("div", "bubble", m.text));
    if (m.edited?.length) el.append(make("small", "", `已改第 ${m.edited.join("、")} 小节，可撤销`));
    return el;
  }));
  if (song.talking) {
    let el;
    if (song.draft) { el = make("div", "msg bot"); el.append(make("div", "bubble", song.draft)); }
    else { el = make("div", "presence"); el.append(make("span", "avatar sm"), make("span", "shimmer", "正在听…")); }
    el.id = "draft"; $("log").append(el);
  }
  starters(song.chat.length || song.talking ? [] : ["这首歌的和弦进行有什么特点？", "哪几小节最难？怎么练？", "把前 4 小节换成更简单的按法"].map((t) => ["chat", t, () => say(t)]));
  sendState();
  if (low) box.scrollTop = box.scrollHeight;
}
function starters(list) {
  $("starters").replaceChildren(...list.map(([name, text, run]) => { const b = make("button", "starter"); b.type = "button"; b.append(icon(name, 15), text); b.onclick = run; return b; }));
}
function sendState() {
  const stop = !!song?.talking;
  $("send").replaceChildren(icon(stop ? "square" : "arrow-up", stop ? 14 : 16));
  $("send").title = stop ? "停止" : "发送"; $("send").setAttribute("aria-label", $("send").title);
  $("send").disabled = !stop && !$("input").value.trim();
}
function grow() { const t = $("input"); t.style.height = "auto"; t.style.height = `${Math.min(144, t.scrollHeight)}px`; sendState(); }

const link = (text) => /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be)\/\S+$/i.test(text.trim());
function say(text) {
  if (!text.trim() || song?.talking) return;
  // 首页只收链接；开着一首歌时单独贴链接，就是换一首扒
  if (!song || link(text)) { added(komo.call("addUrl", text)); return; }
  $("input").value = ""; grow();
  act("say", song.id, text, bars);
}

/* 播放 */
let chordShown;
function tick() {
  if (!song) return;
  const t = video.currentTime, s = song.score;
  $("clock").textContent = `${clock(t)} / ${clock(video.duration || song.duration || 0)}`;
  if (document.activeElement !== $("seek") || !video.paused) $("seek").value = video.duration ? 1000 * t / video.duration : 0;
  if (!s) { $("nowChord").textContent = $("nextChord").textContent = chordShown = ""; return; }
  if (bars && !video.paused) {
    const from = timeAt(s.beats, barStart(s, bars.from)), to = timeAt(s.beats, barStart(s, bars.to + 1));
    if (t >= to || t < from - 0.3) video.currentTime = Math.max(0, from);
  }
  const beat = beatAt(s.beats, t) + 0.05, i = s.chords.findLastIndex((c) => c.beat <= beat);
  const now = s.chords[i]?.name ?? "", next = s.chords[i + 1]?.name ?? "";
  if (chordShown !== now + "|" + next) { chordShown = now + "|" + next; $("nowChord").textContent = now; $("nextChord").textContent = next && `下一个 ${next}`; }
  tab.cursor(t, !video.paused);
}
const frame = () => { tick(); if (!video.paused) requestAnimationFrame(frame); };
video.addEventListener("play", () => { playIcon(); frame(); });
video.addEventListener("pause", () => { playIcon(); });
for (const e of ["seeked", "loadedmetadata"]) video.addEventListener(e, tick);
function playIcon() { const p = video.paused; $("play").replaceChildren(icon(p ? "play" : "pause", 15)); $("play").setAttribute("aria-label", p ? "播放" : "暂停"); }
playIcon();
const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
video.onclick = $("play").onclick = toggle;
$("seek").oninput = (e) => { if (video.duration) video.currentTime = e.target.value / 1000 * video.duration; };
$("speed").onchange = (e) => { video.playbackRate = video.defaultPlaybackRate = Number(e.target.value); };
$("loop").onclick = $("scope").onclick = () => setBars(null);

/* 添加 */
const added = (p) => p.then((id) => { if (!id) return; $("input").value = ""; grow(); return open(id); }, (e) => toast(e.message));
const choose = () => added(komo.call("chooseFile"));
$("attach").onclick = $("addFile").onclick = choose;
$("new").onclick = home;
addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", (e) => {
  e.preventDefault(); document.body.classList.remove("dragging");
  const file = e.dataTransfer.files[0], text = e.dataTransfer.getData("text");
  if (file) added(komo.call("addFile", komo.pathForFile(file))); else if (text) added(komo.call("addUrl", text));
});

/* 标题栏和聊天 */
$("undo").onclick = () => act("undo", song.id);
$("copy").onclick = () => komo.call("copyText", song.id).then(() => toast("已复制文字谱"), (e) => toast(e.message));
$("composer").onsubmit = (e) => { e.preventDefault(); if (song?.talking) act("stop", song.id); else say($("input").value); };
$("input").oninput = grow;
$("input").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); say(e.target.value); } };
$("sideToggle").onclick = () => $("app").classList.toggle("side-closed");
$("chatToggle").onclick = () => $("app").classList.toggle("chat-closed");
$("search").oninput = drawSongs;
addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); $("app").classList.remove("side-closed"); $("search").focus(); } });

/* 键盘：空格播放；选中一个音后，数字改品位，↑↓ 换弦（音高不变），退格删掉 */
addEventListener("keydown", (e) => {
  if (!song || e.target.closest("input, textarea, select")) return;
  if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); act("undo", song.id); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === " " && !e.target.closest("button")) { e.preventDefault(); toggle(); return; }
  if (e.key === "Escape") { tab.select(null); setBars(null); return; }
  const note = song.score?.notes.find((n) => n.id === tab.selected);
  if (!note) return;
  if (/^\d$/.test(e.key)) {
    digits = (digits + e.key).slice(-2); if (Number(digits) > 22) digits = e.key;
    clearTimeout(digitTimer); digitTimer = setTimeout(() => { digits = ""; }, 900);
    act("editNote", song.id, note.id, { fret: Number(digits) });
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    act("editNote", song.id, note.id, { string: note.string + (e.key === "ArrowUp" ? -1 : 1) });
  } else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); tab.select(null); act("editNote", song.id, note.id, null); }
});

komo.on((e) => {
  if (e.type === "change") { songs(); if (e.id === current) refresh(); }
  else if (e.id !== current || !song) return;
  else if (e.type === "draft") { song.draft = e.text; messages(); }
  else if (e.type === "loop") { setBars(e.bars); video.currentTime = Math.max(0, timeAt(song.score.beats, barStart(song.score, e.bars.from))); video.play().catch(() => {}); }
});
const first = (await komo.call("list"))[0];
if (first) open(first.id); else home();
