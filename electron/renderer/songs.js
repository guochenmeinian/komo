// 曲谱：侧栏里的歌、中间的视频和六线谱、对话里的歌曲卡片。聊天本身由 app.js 管。
import { bindLive } from "./live.js";
import { bindScrubber } from "./scrubber.js";
import { bindDrawer, transition } from "./drawer.js";
import { createPractice } from "./practice.js";
import { barStart, beatAt, TabView, timeAt } from "./tab.js";

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const LINK = /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be)\/\S+$/i;
/** 整条消息就是一个 YouTube 链接 */
export const isVideoLink = (text) => LINK.test(text.trim());
const SHORT = 5;

export function createSongs({ $, el, icon, toast, ask, sessionId, makeRoom, restoreRoom, contextChanged, draft }) {
  const app = $("app"), video = $("video");
  const drawer = bindDrawer({ $, app });
  for (const slot of document.querySelectorAll(".brand-mark, .welcome-head .avatar")) {
    slot.replaceChildren($("askKomo").querySelector(".buddy").cloneNode(true));
    slot.classList.add("pick-avatar");
  }
  const run = (name, ...args) => ask(name, ...args).catch((error) => { toast(error.message); });
  /** 每段对话现在开着哪首歌；null 是用户自己关掉的 */
  const chosen = new Map(), ranges = new Map();
  let all = [], session = null, current = null, song = null, bars = null, everything = false, digits = "", digitTimer;

  const tab = new TabView($("tab"), {
    seek: seekTo,
    pickRange: setBars,
    pick: (bar, extend) => setBars(extend && bars ? { from: Math.min(bars.from, bar), to: Math.max(bars.to, bar) } : bars?.from === bar && bars.to === bar ? null : { from: bar, to: bar }),
  });

  const live = bindLive({ $, seek: seekTo, select: setBars, video, play: () => play() });
  let follow = true, firstView = true;
  function view() {
    const available = !!(song?.hasVideo && !video.error && song.score?.notes.length);
    const following = available && follow;
    $("views").hidden = $("board").hidden = !available;
    $("lane").hidden = !following;
    $("tab").hidden = following || !song?.score;
    $("stage").classList.toggle("following", following);
    $("follow").setAttribute("aria-pressed", following);
    $("sheet").setAttribute("aria-pressed", !following);
    if (following) tab.select(null);
    else if (song?.score) tab.draw(song.score);
    tick();
  }
  function switchView(next) {
    if (follow === next) return;
    transition(() => {
      follow = next;
      view();
      $(follow ? "lane" : "tab").focus({ preventScroll: true });
      if (!follow) tab.reveal();
    });
  }
  $("follow").onclick = () => switchView(true);
  $("sheet").onclick = () => switchView(false);
  const report = () => { if (session) void ask("songShown", session, current, bars).catch(() => {}); };
  function setBars(next) {
    bars = next;
    if (bars) ranges.set(session, { id: current, bars }); else ranges.delete(session);
    tab.range(bars);
    live.range(bars);
    const label = bars && (bars.from === bars.to ? `第 ${bars.from} 小节` : `第 ${bars.from}–${bars.to} 小节`);
    $("loopBars").hidden = $("barsChip").hidden = !bars;
    if (bars) $("barsChip").textContent = `${label} ×`;
    practice.selection(bars);
    report();
  }

  // ── 侧栏 ──
  async function load() { all = await ask("songs"); drawList(); practice.library(all); }
  function drawList() {
    const q = $("search").value.normalize("NFKC").trim().toLowerCase();
    const words = q.split(/\s+/);
    const found = all.filter((s) => {
      const text = (s.title + " " + s.id).normalize("NFKC").toLowerCase();
      return words.every((word) => text.includes(word));
    });
    const shown = q || everything ? found : found.slice(0, SHORT);
    $("songs").replaceChildren(...shown.map((s) => {
      const entry = el("div", "session-entry"), row = el("button", s.id === current ? "row on" : "row"), name = el("div", "row-text");
      row.type = "button"; row.title = s.title; row.onclick = () => open(s.id);
      name.append(el("div", "row-name", s.title));
      row.append(name, s.busy || s.failed ? el("span", `row-dot ${s.busy ? "running" : "failed"}`) : el("span", "row-time", clock(s.duration ?? 0)));
      const trash = el("button", "session-trash");
      trash.type = "button"; trash.title = "删除"; trash.setAttribute("aria-label", `删除 ${s.title}`); trash.append(icon("trash", 15));
      trash.onclick = () => run("songRemove", s.id);
      entry.append(row, trash);
      return entry;
    }));
    if (!found.length) $("songs").append(el("div", "side-empty", q ? "没有找到" : "贴 YouTube 链接或拖视频进来，就开始扒谱"));
    if (q) {
      const find = el("button", "side-more", "在 YouTube 找视频…");
      find.type = "button";
      find.onclick = () => { makeRoom(); draft("帮我在 YouTube 找吉他演奏视频，先列出候选：" + $("search").value.trim()); };
      $("songs").append(find);
    }
    if (!q && found.length > SHORT) {
      const more = el("button", "side-more", everything ? "收起" : `全部 ${found.length} 首`);
      more.type = "button"; more.onclick = () => { everything = !everything; drawList(); };
      $("songs").append(more);
    }
  }

  // ── 打开和关上 ──
  // 曲谱是当前对话的上下文。点歌不切换会话，也不改动最初的关联。
  function open(id) {
    chosen.set(session, id);
    show(id);
  }
  $("songChip").onclick = close;
  function draftPractice(remind) {
    if (!song) return;
    const range = bars ? `第 ${bars.from === bars.to ? bars.from : bars.from + "–" + bars.to} 小节` : "";
    const target = `《${song.title}》${range}（曲谱 ${song.id}）`;
    draft(remind ? `明晚 8 点提醒我练习${target}，留 20 分钟。` : `结合我的吉他水平，帮我安排今天练习${target}的步骤。`);
  }
  $("practiceSong").onclick = () => draftPractice(false);
  $("remindSong").onclick = () => draftPractice(true);
  function show(id) {
    if (id === current) { if (id) makeRoom(); return; }
    scrub.reset();
    const hadSong = !!current;
    digits = "";
    $("speed").value = "1";
    video.pause(); video.removeAttribute("src"); video.load();
    live.configure(null);
    firstView = follow = true;
    $("importIssue").hidden = true;
    $("issueDetails").open = false;
    $("issueMessage").textContent = "";
    $("linkForm").hidden = true;
    $("linkForm").reset();
    $("linkError").textContent = "";
    $("useLink").setAttribute("aria-expanded", "false");
    tab.clear(); song = null; current = id;
    if (id) makeRoom(); else if (hadSong) restoreRoom();
    setBars(null);
    draw(); drawList(); contextChanged();
    if (id) void refresh();
  }
  function close() { chosen.set(session, null); show(null); }
  /** 换了对话：有歌就开着它的歌 */
  function onSession(id) {
    if (id === session) return;
    scrub.reset();
    video.pause();
    tab.select(null);
    session = id;
    const next = chosen.has(id) ? chosen.get(id) : all.find((s) => s.sessionId === id)?.id ?? null;
    const saved = ranges.get(id);
    if (next !== current) show(next);
    setBars(saved && saved.id === next ? saved.bars : null);
  }

  let refreshing, again = false;
  function refresh() {
    if (refreshing) { again = true; return refreshing; }
    refreshing = pullSong().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function pullSong() {
    try {
      do {
        again = false;
        const id = current, next = id && await ask("songView", id);
        if (id !== current) { again = true; continue; }
        if (id && !next) { chosen.set(session, null); show(null); return; }
        song = next || null;
        draw();
      } while (again);
    } catch (error) { toast(error.message); }
  }

  function draw() {
    practice.draw(song);
    $("songContext").hidden = !song;
    if (song) $("songChip").textContent = "♫ " + song.title + " ×";
    app.classList.toggle("has-song", !!current);
    $("stage").hidden = !current;
    if (!current) app.classList.remove("score-focus");
    else if (!song) drawer.show(true, false);
    $("welcomeTitle").textContent = current ? "一起练这首" : "今天想做点什么？";
    const playable = song?.hasVideo && !video.error;
    video.closest(".watch").hidden = !playable;
    $("play").disabled = $("seek").disabled = !playable;
    $("play").closest(".controls").hidden = !song?.hasVideo && !song?.score;
    if (!song) { view(); $("songTitle").textContent = ""; $("songFacts").textContent = ""; $("jobs").hidden = true; return; }
    const s = song.score;
    const fallback = { "YouTube 视频": "YouTube video", "正在读取视频…": "Reading video…" };
    $("songTitle").textContent = $("songTitle").title = Object.hasOwn(fallback, song.title) ? fallback[song.title] : song.title;
    $("songFacts").textContent = $("songFacts").title = s?.key ? `${Math.round(s.bpm)} BPM · ${s.beatsPerBar} beats/bar · ${s.key} · ${s.capo ? `Capo ${s.capo}` : "No capo"}` : "";
    $("songRedo").disabled = !song.hasVideo || [song.video, song.chords, song.tab].some((j) => j.state === "running");
    $("songUndo").disabled = !song.canUndo; $("songCopy").disabled = !s?.notes.length;
    if (song.hasVideo && !video.getAttribute("src")) { video.src = `/video/${song.id}`; video.playbackRate = video.defaultPlaybackRate = Number($("speed").value); }
    jobs();
    if (bars && (!s || barStart(s, bars.to) >= s.beats.length)) setBars(null);
    if (firstView && playable && s?.notes.length && !$("pending").querySelector(".ask-card") && !$("input").value) {
      drawer.show(false, false);
    }
    const focusLane = firstView && app.classList.contains("score-focus");
    firstView = false;
    live.configure(s);
    live.range(bars);
    if (!s) tab.clear();
    view();
    if (focusLane) $("lane").focus({ preventScroll: true });
  }

  /** 一直显示已经等了多久；平时一分钟左右，超过两分钟多半是网络慢 */
  function waited(j) {
    if (!j.startedAt) return "";
    const s = Math.max(0, Math.floor((Date.now() - j.startedAt) / 1000));
    return ` · ${clock(s)}${s >= 120 ? " · Taking longer than usual" : ""}`;
  }
  const working = () => song && [song.video, song.chords, song.tab].some((j) => j.state === "running");
  setInterval(() => { if (working()) jobs(); }, 1000);
  $("useFile").onclick = () => $("addSong").click();
  $("useLink").onclick = () => {
    const form = $("linkForm");
    form.hidden = !form.hidden;
    $("useLink").setAttribute("aria-expanded", !form.hidden);
    $("linkError").textContent = "";
    if (!form.hidden) $("newVideo").focus();
  };
  $("linkForm").onsubmit = async (event) => {
    event.preventDefault();
    const url = $("newVideo").value.trim(), id = current;
    if (!isVideoLink(url)) {
      $("linkError").textContent = "Enter a YouTube video link.";
      return;
    }
    const button = event.currentTarget.querySelector("button");
    button.disabled = true;
    try {
      await link(url, session);
    } catch {
      if (current === id) $("linkError").textContent = "Couldn’t open that link. Check the URL and try again.";
    } finally { button.disabled = false; }
  };
  $("tryAgain").onclick = async () => {
    $("tryAgain").disabled = true;
    try { await run("songRetry", song.id); }
    finally { $("tryAgain").disabled = false; }
  };
  function jobs() {
    const youtube = song.source.kind === "youtube";
    const names = { video: youtube ? "Download" : "Import", chords: "Chords", tab: "Tab" };
    const list = Object.keys(names).map((k) => [names[k], song[k]]);
    const failed = list.some(([, j]) => j.state === "error"), running = working();
    const blocked = !song.hasVideo && !song.score && song.video.state === "error";
    $("importIssue").hidden = !blocked;
    $("practiceSong").hidden = $("remindSong").hidden = blocked;
    $("jobs").hidden = blocked || (!failed && !running);
    if (blocked) {
      $("welcomeTitle").textContent = "换个视频试试？";
      $("practiceTip").textContent = "告诉我曲名或演奏者，我可以帮你找其他版本。";
      const error = song.video.error || "";
      const verify = youtube && /not a bot|confirm you.re|sign in to confirm/i.test(error);
      $("issueTitle").textContent = verify ? "YouTube needs verification" : "Couldn’t open this video";
      $("issueHint").textContent = verify
        ? "Komo couldn’t access this video. Choose a local copy or try a different link."
        : youtube ? "Check that the video is public, or choose a local copy." : "Check that the file is still available, or choose another video.";
      $("issueMessage").textContent = error;
      $("issueDetails").hidden = !error;
      return;
    }
    const items = list.filter(([, j]) => j.state !== "waiting").map(([name, j]) => {
      if (j.state === "error") {
        const detail = el("details", "job");
        detail.append(el("summary", null, name + " unavailable"), el("pre", null, j.error));
        return detail;
      }
      return el("span", "job " + j.state, j.state === "done" ? name + " ✓" :
        name + (j.progress ? " " + Math.round(j.progress) + "%" : "…") + waited(j));
    });
    $("jobs").replaceChildren(...items);
    if (failed && !running) {
      const b = el("button", "btn quiet", "Retry");
      b.type = "button";
      b.onclick = () => run("songRetry", song.id);
      $("jobs").append(b);
    }
  }

  // ── 播放 ──
  video.addEventListener("error", () => {
    if (!song?.hasVideo || !video.getAttribute("src")) return;
    $("play").disabled = $("seek").disabled = true;
    video.closest(".watch").hidden = true;
    view();
    toast("Video unavailable. You can still read the score.");
  });
  let chordShown, lastClock, lastDuration;
  // 和弦按拍号排好。跳转和正常播放复用同一查找，不逐帧倒扫整首。
  function chordAt(chords, beat) {
    let lo = 0, hi = chords.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (chords[mid].beat <= beat) lo = mid + 1; else hi = mid;
    }
    return lo - 1;
  }
  let lastPosition;
  function tick() {
    if (!song) return;
    const t = scrub.time ?? video.currentTime, s = song.score;
    const duration = video.duration || song.duration || 0;
    const seconds = Math.floor(t);
    if (lastClock !== seconds || lastDuration !== duration) {
      $("clock").textContent = `${clock(t)} / ${clock(duration)}`;
      lastClock = seconds;
      lastDuration = duration;
    }
    const position = video.duration ? Math.round(Number($("seek").max) * t / video.duration) : 0;
    if (lastPosition !== position) {
      $("seek").style.setProperty("--played", position / Number($("seek").max) * 100 + "%");
      lastPosition = position;
    }
    if (scrub.time == null && $("seek").valueAsNumber !== position) $("seek").value = position;
    if (!s) { $("chordLabel").textContent = $("nowChord").textContent = $("nextChord").textContent = chordShown = ""; return; }
    if (scrub.time == null && bars && !video.paused && !video.seeking) {
      const from = timeAt(s.beats, barStart(s, bars.from)), to = timeAt(s.beats, barStart(s, bars.to + 1));
      if (t >= to || t < from - 0.3) video.currentTime = Math.max(0, from);
    }
    const beat = beatAt(s.beats, t), i = chordAt(s.chords, beat + 0.05);
    const now = s.chords[i]?.name ?? "", next = s.chords[i + 1]?.name ?? "";
    if (chordShown !== `${now}|${next}`) {
      chordShown = `${now}|${next}`;
      $("chordLabel").textContent = now ? "Now" : next ? "Up next" : "";
      $("nowChord").textContent = now || next;
      $("nextChord").textContent = now && next ? `Next  ${next}` : "";
    }
    if (!$("board").hidden) live.tick(t, beat);
    if (!$("tab").hidden) tab.cursor(t, !video.paused, beat);
  }
  let animation;
  let paintedTime;
  const frame = () => {
    if (paintedTime !== video.currentTime) {
      paintedTime = video.currentTime;
      tick();
    }
    if (!video.paused) animation = requestAnimationFrame(frame);
  };
  function playIcon() {
    const paused = video.paused;
    $("play").replaceChildren(icon(paused ? "play" : "pause", 15));
    $("play").setAttribute("aria-label", paused ? "Play" : "Pause");
  }
  video.addEventListener("play", () => { playIcon(); cancelAnimationFrame(animation); frame(); });
  video.addEventListener("pause", () => { cancelAnimationFrame(animation); playIcon(); });
  for (const e of ["seeked", "loadedmetadata"]) video.addEventListener(e, tick);
  playIcon();
  const play = () => video.play().catch((error) => {
    if (error.name !== "AbortError") toast("Playback failed. Check the local video file.");
  });
  video.addEventListener("ended", () => {
    if (scrub.time != null || !bars || !song?.score) return;
    const start = Math.max(0, timeAt(song.score.beats, barStart(song.score, bars.from)));
    if (start >= video.duration) return;
    video.currentTime = start;
    void play();
  });
  const toggle = () => { if (!song?.hasVideo) return; if (video.paused) void play(); else video.pause(); };
  video.onclick = $("play").onclick = toggle;
  function seekTo(time) {
    if (!Number.isFinite(video.duration)) return;
    const t = Math.max(0, Math.min(time, video.duration));
    const s = song?.score;
    if (bars && s && (t < timeAt(s.beats, barStart(s, bars.from)) || t >= timeAt(s.beats, barStart(s, bars.to + 1)))) setBars(null);
    video.currentTime = t;
    tick();
    if (!$("tab").hidden) tab.reveal();
  }
  const scrub = bindScrubber({ slider: $("seek"), video, render: tick, commit: seekTo, play });

  $("speed").onchange = (e) => { practice.selection(bars); video.playbackRate = video.defaultPlaybackRate = Number(e.target.value); };
  $("loopBars").onclick = $("barsChip").onclick = () => setBars(null);

  $("songClose").onclick = close;
  $("songUndo").onclick = () => run("songUndo", current);
  $("songCopy").onclick = () => ask("songCopy", current).then(() => toast("Tab copied"), (error) => toast(error.message));
  $("songRedo").onclick = () => { if (confirm("Transcribe again? This replaces the score and your edits. Your chat will be kept.")) run("songRedo", current); };

  /* 键盘：空格播放；选中一个音后，数字改品位，↑↓ 换弦（音高不变），退格删掉 */
  $("stage").addEventListener("pointerup", (e) => { if (!e.target.closest("button, input, select, .tab")) $("tab").focus({ preventScroll: true }); });
  $("stage").addEventListener("keydown", (e) => {
    if (!song || e.target.closest("input, select")) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); run("songUndo", song.id); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target === $("lane") && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      const beats = song.score.beats;
      seekTo(timeAt(beats, beatAt(beats, video.currentTime) + (e.key === "ArrowLeft" ? -1 : 1)));
      return;
    }
    if (e.key === " " && !e.target.closest("button")) { e.preventDefault(); toggle(); return; }
    if (e.key === "Escape") { e.stopPropagation(); tab.select(null); setBars(null); return; }
    const note = song.score?.notes.find((n) => n.id === tab.selected);
    if (!note) return;
    if (/^\d$/.test(e.key)) {
      digits = (digits + e.key).slice(-2); if (Number(digits) > 22) digits = e.key;
      clearTimeout(digitTimer); digitTimer = setTimeout(() => { digits = ""; }, 900);
      run("songEditNote", song.id, note.id, { fret: Number(digits) });
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      run("songEditNote", song.id, note.id, { string: note.string + (e.key === "ArrowUp" ? -1 : 1) });
    } else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); tab.select(null); run("songEditNote", song.id, note.id, null); }
  });

  /** 刚加进来的歌：在这段对话旁边打开 */
  async function added(id, where = session) {
    void load().catch(() => {});
    chosen.set(where, id);
    if (where === session) show(id);
  }
  const changed = new Set();
  async function onEvent(e) {
    if (e.type === "open") return void added(e.id, e.sessionId);
    if (e.type === "change") {
      if (!changed.size) requestAnimationFrame(() => {
        void load().catch(() => {});
        if (changed.has(current)) void refresh();
        changed.clear();
      });
      changed.add(e.id);
      return;
    }
    if (e.type === "loop" && e.sessionId !== session) {
      ranges.set(e.sessionId, { id: e.id, bars: e.bars });
      return;
    }
    if (e.type === "loop" && e.id === current) {
      await refresh();
      if (e.sessionId !== session || e.id !== current || !song?.score) return;
      setBars(e.bars);
      const start = () => { if (e.sessionId !== session || e.id !== current || !song?.score || bars !== e.bars) return; video.currentTime = Math.max(0, timeAt(song.score.beats, barStart(song.score, e.bars.from))); void play(); };
      if (video.readyState >= 1) start(); else video.addEventListener("loadedmetadata", start, { once: true });
    }
  }
  /** 对话里的卡片，点一下看谱 */
  function card(id, title) {
    const box = el("div", "file-card"), b = el("button", "file-result");
    box.dataset.song = id;
    b.type = "button"; b.append(icon("music", 17), el("span", null, all.find((s) => s.id === id)?.title ?? title ?? "打开谱面"), icon("chevron-right", 14));
    b.onclick = () => open(id);
    box.append(b);
    return box;
  }
  const practice = createPractice({ $, el, ask, toast, sessionId, reload: load,
    async resume(id, point) {
      const where = session;
      open(id);
      if (!point) return;
      await refresh();
      if (where !== session || song?.id !== id || !song.score) return;
      const score = song.score;
      if (barStart(score, point.to) >= score.beats.length) return toast("Score updated. Select the bars again.");
      $("speed").value = String(point.speed);
      setBars({ from: point.from, to: point.to });
      video.playbackRate = video.defaultPlaybackRate = point.speed;
      const start = Math.max(0, timeAt(score.beats, barStart(score, point.from)));
      video.currentTime = start;
      tick();
      if (!$("tab").hidden) tab.reveal();
      ($("lane").hidden ? $("tab") : $("lane")).focus({ preventScroll: true });
    },
  });
  const ready = load().catch((error) => toast(error.message));
  const link = (url, where) => ask("songAdd", url, where).then((id) => added(id, where));
  return { drawer, updatePlan: practice.updatePlan, onEvent, onSession: (id) => { void ready.then(() => { if (sessionId() === id) onSession(id); }); }, added, card, drawList, link };
}
