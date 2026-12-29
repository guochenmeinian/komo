import { bindRate } from "./rate.js";
// 曲谱：侧栏里的歌、中间的视频和六线谱、对话里的歌曲卡片。聊天本身由 app.js 管。
import { createWorkspace } from "./workspace.js";
import { bindLive } from "./live.js";
import { bindScrubber } from "./scrubber.js";
import { bindDrawer, transition } from "./drawer.js";
import { createPractice } from "./practice-log.js";
import { barStart, beatAt, TabView, timeAt } from "./tab.js";

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const LINK = /^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be)\/\S+$/i;
/** 整条消息就是一个 YouTube 链接 */
export const isVideoLink = (text) => LINK.test(text.trim());
const SHORT = 5;

export function createSongs({ $, el, icon, toast, ask, sessionId, makeRoom, restoreRoom, contextChanged, draft, conversation }) {
  const app = $("app"), video = $("video");
  const setRate = bindRate($, video, () => practice.selection(bars));
  const drawer = bindDrawer({ $, app });
  const run = (name, ...args) => ask(name, ...args).catch((error) => { toast(error.message); });
  const ranges = new Map();
  const workspace = createWorkspace({ $, el, icon, ask, toast, draft, drawer, makeRoom, restoreRoom, contextChanged, conversation,
    mount: show,
    stash(item) {
      if (item.song !== current || !song) return;
      Object.assign(item, { time: video.currentTime, bars, follow, speed: $("speed").value, scroll: $("tab").scrollTop });
    },
  });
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
    $("tab").hidden = following || !song?.score || (!song.score.notes.length && !song.score.chords.length);
    $("scoreNotice").hidden = !song?.hasVideo && !song?.score;
    const cover = song?.staticImage;
    const notice = cover ? song.score ? "Static image · Existing tab is an unverified estimate" : "Static image · Playback only. Open a performance video for tab."
      : song?.score?.notes.length ? "Estimated fingering" : "";
    $("scoreNotice").textContent = notice;
    if (!following && song?.score?.notes.some(n => n.sure < .6)) {
      $("scoreNotice").append(el("span", "uncertain-key", "Amber · check by ear"));
    }
    if (!$("scoreNotice").textContent) $("scoreNotice").hidden = true;
    $("stage").classList.toggle("following", following);
    $("follow").setAttribute("aria-pressed", following);
    $("sheet").setAttribute("aria-pressed", !following);
    if (following) tab.select(null);
    else if (!$("tab").hidden && tab.score !== song.score) tab.draw(song.score);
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
  const report = () => {
    if (!session) return;
    const position = current && song?.hasVideo && video.readyState > 0
      ? { seconds: video.currentTime, rate: video.playbackRate } : undefined;
    return ask("songShown", session, current, bars, position).catch(() => {});
  };
  function setBars(next) {
    bars = next;
    if (current && workspace.active()?.song === current) workspace.active().bars = bars;
    tab.range(bars);
    live.range(bars);
    const label = bars && (bars.from === bars.to ? `第 ${bars.from} 小节` : `第 ${bars.from}–${bars.to} 小节`);
    $("loopBars").hidden = $("barsChip").hidden = !bars;
    if (bars) $("barsChip").textContent = `${label} ×`;
    practice.selection(bars);
    report();
  }

  // ── 侧栏 ──
  let libraryVersion = 0, libraryKey;
  async function load() {
    const version = ++libraryVersion;
    const list = await ask("songs");
    if (version !== libraryVersion) return;
    all = arrange(list);
    // Segment completions update the score, not the library rows. Keep the
    // current DOM (including a pointer-down row) until its contents change.
    const key = JSON.stringify(all.map(s => [s.id, s.title, s.duration, s.busy, s.failed, s.practice, s.sourceKind, s.playbackOnly]));
    if (key === libraryKey) return;
    libraryKey = key;
    workspace.prune(new Set(all.map(s => s.id)));
    for (const s of all) workspace.rename(s.id, s.title);
    drawList();
    practice.library(all.filter(s => !s.failed && !s.busy && !s.playbackOnly));
  }
  const orderKey = "komo.songOrder";
  /** 手动排过的按排的来，新的歌在最前 */
  function arrange(list) {
    let order = [];
    try { order = JSON.parse(localStorage.getItem(orderKey)) ?? []; } catch { /* 当作没排过 */ }
    return list.map((song, i) => [order.indexOf(song.id), i, song]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  }
  workspace.sortable($("songs"), ids => {
    // 只显示前几首时，没显示的接在后面
    localStorage.setItem(orderKey, JSON.stringify([...ids, ...all.map(s => s.id).filter(id => !ids.includes(id))]));
    all = arrange(all);
    drawList();
  }, drawList);
  function drawList() {
    workspace.library();
    const q = $("search").value.normalize("NFKC").trim().toLowerCase();
    const words = q.split(/\s+/);
    const found = all.filter((s) => {
      const text = (s.title + " " + s.id).normalize("NFKC").toLowerCase();
      return words.every((word) => text.includes(word));
    });
    const shown = q || everything ? found : found.slice(0, SHORT);
    $("songs").replaceChildren(...shown.map((s) => {
      return workspace.row({ mark:workspace.mark({ song:s.id, name:s.title }), name:s.title, current:s.id === current, drag:!q && s.id, run:() => open(s.id),
        end:s.busy || s.failed ? el("span", `row-dot ${s.busy ? "running" : "failed"}`) : el("span", "row-time", clock(s.duration ?? 0)),
        actions:[["trash", "删除", () => run("songRemove", s.id)]] });
    }));
    if (!found.length && !$("documents").childElementCount) $("songs").append(el("div", "side-empty", q ? "没有找到" : "还没有资料，点 + 添加，或贴 YouTube 链接扒谱"));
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
    workspace.add({ key:id, song:id, name:all.find(s => s.id === id)?.title || "曲谱" });
  }
  $("songChip").onclick = close;
  function draftPractice(remind) {
    if (!song) return;
    const range = bars ? `第 ${bars.from === bars.to ? bars.from : bars.from + "–" + bars.to} 小节` : "";
    const target = `《${song.title}》${range}（曲谱 ${song.id}）`;
    draft(remind ? `提醒我练习${target}，时间是` : `${target}怎么练？`);
  }
  $("practiceSong").onclick = () => draftPractice(false);
  $("remindSong").onclick = () => draftPractice(true);
  function show(id, saved) {
    if (id === current) { if (id) makeRoom(); return; }
    scrub.reset();
    const hadSong = !!current;
    digits = "";
    video.pause(); video.removeAttribute("src"); video.load();
    live.configure(null);
    firstView = true;
    follow = saved?.follow ?? true;
    setRate(saved?.speed || 1);
    $("importIssue").hidden = $("songActivity").hidden = true;
    $("songActivity").replaceChildren();
    $("log").querySelectorAll(".before-import").forEach(node => node.classList.remove("before-import"));
    tab.clear(); song = null; current = id;
    if (id) makeRoom(); else if (hadSong) restoreRoom();
    setBars(saved?.bars || null);
    draw(); drawList(); contextChanged();
    if (id) void refresh();
  }
  function close() { workspace.close(); }
  function onSession(id) {
    if (id === session) return;
    if (current && session) void ask("songShown", session, null, null).catch(() => {});
    workspace.use(id, all);
    session = id;
    show(null);
    const saved = ranges.get(id);
    if (saved) {
      ranges.delete(id);
      open(saved.id);
      setBars(saved.bars);
    }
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
        const id = current;
        if (!id) break;
        const next = await ask("songView", id);
        if (id !== current) { again = true; continue; }
        if (id && !next) { close(); return; }
        if (!song && next && [next.video,next.chords,next.tab].some(j => j.state === "running")) {
          for (const node of $("log").children) node.classList.add("before-import");
        }
        song = next || null;
        draw();
      } while (again);
    } catch (error) { toast(error.message); }
  }

  function draw() {
    practice.draw(song);
    if (song?.score && !song.score.chords.length && !song.score.notes.length) $("practice").hidden = true;
    const visible = !!(song?.hasVideo || song?.score);
    $("songContext").hidden = !visible;
    if (visible) $("songChip").textContent = "♫ " + song.title + " ×";
    app.classList.toggle("has-song", visible);
    $("stage").hidden = !visible;
    if (!visible) app.classList.remove("score-focus");
    else if (firstView) drawer.show(true, false);
    $("welcomeTitle").textContent = visible ? "一起练这首" : "今天想练什么？";
    $("importIssue").hidden = !song || visible;
    if (song && !visible) {
      const failed = song.video.state === "error";
      const verification = /not a bot|confirm you.re|sign in to confirm/i.test(song.video.error || "");
      $("issueTitle").textContent = failed ? verification ? "YouTube 要求验证，暂时无法读取视频。" : "视频导入失败，请检查文件或链接。" : "正在导入视频…";
      for (const id of ["tryAgain","useFile","useLink"]) $(id).hidden = !failed;
    }
    contextChanged();
    const playable = song?.hasVideo && !video.error;
    video.closest(".watch").hidden = !playable;
    $("play").disabled = $("seek").disabled = !playable;
    $("play").closest(".controls").hidden = !song?.hasVideo && !song?.score;
    if (!song) { view(); $("songTitle").textContent = ""; $("songFacts").textContent = ""; $("jobs").hidden = true; return; }
    const s = song.score;
    const fallback = { "YouTube 视频": "YouTube video", "正在读取视频…": "Reading video…" };
    $("songTitle").textContent = $("songTitle").title = Object.hasOwn(fallback, song.title) ? fallback[song.title] : song.title;
    $("songFacts").textContent = $("songFacts").title = s?.key ? `${Math.round(s.bpm)} BPM · ${s.beatsPerBar} beats/bar · ${s.key} · ${s.capo ? `Capo ${s.capo}` : "No capo"}` : "";
    workspace.rename(song.id, $("songTitle").textContent);
    $("songRedo").disabled = !!song.staticImage || !song.hasVideo || [song.video, song.chords, song.tab].some((j) => j.state === "running");
    $("songUndo").disabled = !song.canUndo; $("songCopy").disabled = !s?.notes.length;
    if (song.hasVideo && !video.getAttribute("src")) { video.src = `/video/${song.id}`; video.playbackRate = video.defaultPlaybackRate = Number($("speed").value); }
    jobs();
    if (bars && (!s || barStart(s, bars.to) >= s.beats.length)) setBars(null);
    if ($("notesPane").hidden && firstView && playable && s?.notes.length && !$("pending").querySelector(".ask-card") && !$("input").value) {
      drawer.show(false, false);
    }
    const focusLane = firstView && app.classList.contains("score-focus");
    const restore = firstView && visible ? workspace.active() : null;
    if (visible) firstView = false;
    live.configure(s);
    live.range(bars);
    if (!s) tab.clear();
    view();
    if (restore?.time && song.hasVideo) {
      video.currentTime = restore.time;
      tick();
    }
    if (restore?.scroll) $("tab").scrollTop = restore.scroll;
    if (focusLane) $("lane").focus({ preventScroll: true });
  }

  const working = () => song && [song.video, song.chords, song.tab].some(j => j.state === "running");
  function activity() {
    const host = $("songActivity"), {video, chords, tab} = song;
    const progress = tab.total ? song.segmentsDone.length + " / " + tab.total : "";
    const downloading = video.state === "running";
    const busy = working();
    const message = video.state === "error" ? "导入失败" : downloading ? (song.source.kind === "youtube" ? "正在下载视频" : "正在导入视频") + (video.progress ? " · " + Math.round(video.progress) + "%" : "")
      : song.staticImage ? song.score ? "静态画面，已有指法仅供参考" : "检测到静态画面，仅播放。请换一段能看到演奏的视频。"
      : tab.state === "running" ? progress ? "正在识别指法 · 已处理 " + progress + " 段" : "正在分析节拍与起音"
      : chords.state === "running" ? "正在分析和弦" : tab.state === "error" || chords.state === "error" ? "部分分析未完成"
      : song.score?.notes.length ? "指法为估计值，黄色数字需听辨确认" : "未识别到可用指法";
    if (downloading) $("issueTitle").textContent = message;
    host.hidden = !song.hasVideo && !song.score && !downloading;
    if (host.hidden) $("log").classList.add("show-previous");
    if (!host.firstChild) {
      const title = el("strong"), detail = el("span"), meter = el("progress"), history = el("button", "", "显示之前的对话");
      history.type = "button";
      history.onclick = () => {
        const show = $("log").classList.toggle("show-previous");
        history.textContent = show ? "收起之前的对话" : "显示之前的对话";
      };
      $("log").classList.remove("show-previous");
      host.append(title,detail,meter,history);
    }
    const [title, detail, meter, history] = host.children;
    title.textContent = song.title;
    detail.textContent = message;
    meter.hidden = !busy;
    meter.setAttribute("aria-label", message);
    if ((downloading && video.progress != null) || (tab.state === "running" && tab.total)) {
      meter.max = 100;
      meter.value = downloading ? video.progress : tab.progress ?? 0;
    } else meter.removeAttribute("value");
    history.hidden = host.hidden || !$("log").querySelector(".before-import");
    return progress;
  }
  $("useFile").onclick = () => $("addSong").click();
  $("useLink").onclick = () => { workspace.home(); $("input").focus(); };
  $("dismissIssue").onclick = close;
  $("tryAgain").onclick = async () => {
    $("tryAgain").disabled = true;
    try { await run("songRetry", song.id); }
    finally { $("tryAgain").disabled = false; }
  };
  function jobs() {
    const progress = activity();
    const youtube = song.source.kind === "youtube";
    const names = { video: youtube ? "Download" : "Import", chords: "Chords", tab: "Tab" };
    const list = Object.keys(names).map((k) => [names[k], song[k]]);
    const failed = list.some(([, j]) => j.state === "error"), running = working();
    $("jobs").hidden = !failed && !running;
    const items = list.filter(([, j]) => j.state !== "waiting" && j.state !== "skipped").map(([name, j]) => {
      if (j.state === "error") {
        const detail = el("details", "job");
        detail.append(el("summary", null, name + " unavailable"), el("pre", null, j.error));
        return detail;
      }
      return el("span", "job " + j.state, j.state === "done" ? name + " ✓" :
        j === song.tab && progress ? "Tab · " + progress + " sections" :
        name + (j.progress ? " " + Math.round(j.progress) + "%" : "…"));
    });
    $("jobs").replaceChildren(...items);
    if (running && progress) {
      const meter = el("progress");
      meter.max = song.tab.total;
      meter.value = song.segmentsDone.length;
      meter.setAttribute("aria-label", "Tab sections completed");
      $("jobs").append(meter);
    }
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

  $("loopBars").onclick = $("barsChip").onclick = () => setBars(null);

  $("songClose").onclick = () => workspace.home();
  $("songUndo").onclick = () => run("songUndo", current);
  $("songCopy").onclick = () => ask("songCopy", current).then(() => toast("Tab copied"), (error) => toast(error.message));
  $("songRedo").onclick = () => { if (confirm("Transcribe again? This replaces the score and your edits. Your chat will be kept.")) run("songRedo", current); };

  /* 键盘：空格播放；选中一个音后，数字改品位，↑↓ 换弦（音高不变），退格删掉 */
  $("stage").addEventListener("pointerup", (e) => { if (!e.target.closest("button, input, select, .tab")) $("tab").focus({ preventScroll: true }); });
  $("stage").addEventListener("keydown", (e) => {
    if (!song || !$("panel").hidden || e.target.closest("input, select")) return;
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
  async function added(id, where = session, focus = true) {
    workspace.add({key:id, song:id, name:all.find(s => s.id === id)?.title || "正在导入…"}, where, focus);
    if (!focus && where === session) report();
    void load().catch(() => {});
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
      setRate(point.speed);
      setBars({ from: point.from, to: point.to });
      const start = Math.max(0, timeAt(score.beats, barStart(score, point.from)));
      video.currentTime = start;
      tick();
      if (!$("tab").hidden) tab.reveal();
      ($("lane").hidden ? $("tab") : $("lane")).focus({ preventScroll: true });
    },
  });
  const ready = load().catch((error) => toast(error.message));
  const link = (url, where) => ask("songAdd", url, where).then((id) => added(id, where));
  return { workspace, ready, drawer, report, currentScore: () => ({ song, bars }), updatePlan: practice.updatePlan, onEvent, onSession: (id) => { void ready.then(() => { if (sessionId() === id) onSession(id); }); }, added, card, drawList, link };
}
