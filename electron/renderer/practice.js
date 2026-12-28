// 打卡和每日提醒分开保存。播放、选区和打开曲谱都不会自动打卡。
const label = (p) => `第 ${p.from === p.to ? p.from : p.from + "–" + p.to} 小节`;
const summary = (p) => `${label(p)} · ${p.speed}× · 本周 ${p.count}/${p.goal} 天`;

export function createPractice({ $, el, ask, toast, sessionId, resume, reload }) {
  let song, bars, tasks = [], library = [], brief = false;
  const options = $("practiceOptions");
  const reminder = (id) => tasks.find((t) => t.practiceSongId === id);
  function home() {
    const box = $("practiceHome");
    const recent = library.filter((s) => s.practice).sort((a,b) => b.practice.at - a.practice.at);
    box.hidden = !recent.length;
    $("todayCard").hidden = box.hidden && $("brief").hidden;
    const view = JSON.stringify([brief, recent.map((s) => [s.id, s.title, s.practice.at, s.practice.count, s.practice.today, reminder(s.id)?.next])]);
    if (view === box.dataset.view) return;
    box.dataset.view = view;
    box.replaceChildren();
    for (const s of recent.slice(0, brief ? 3 : 1)) {
      const p = s.practice, task = reminder(s.id);
      const row = el("article", "brief-item"), text = el("div", "brief-text");
      const meter = el("progress");
      meter.max = p.goal;
      meter.value = Math.min(p.count, p.goal);
      meter.setAttribute("aria-label", "本周练习进度");
      const next = task?.next ? " · 下次提醒 " + new Date(task.next).toLocaleString("zh-CN", { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" }) : "";
      text.append(el("b", null, s.title), el("p", null, summary(p)), el("small", null, (p.today ? "今天已打卡" : "上次 " + p.days.at(-1)) + next), meter);
      const button = el("button", "btn secondary", "接着练");
      button.type = "button";
      button.onclick = () => resume(s.id, p);
      row.append(text, button);
      box.append(row);
    }
  }
  function select(next) {
    bars = next;
    $("savePractice").disabled = !bars;
    $("savePractice").textContent = song?.practice?.today ? "更新进度" : "打卡";
    $("practiceStatus").textContent = song?.practice ? summary(song.practice) : bars ? label(bars) + " · 打卡保存当前速度" : "点小节号选一段，打卡保存进度";
  }
  function syncPlan() {
    const task = reminder(song?.id);
    $("stopPractice").hidden = !task;
    $("dailyPractice").textContent = task ? "更新提醒" : "开启提醒";
    $("planPractice").textContent = task?.enabled ? "每天 " + task.schedule?.time || "练习计划" : "练习计划";
    if (options.hidden) $("practiceTime").value = task?.schedule.time || "20:00";
  }
  function draw(next) {
    if (next?.id !== song?.id) {
      options.hidden = true;
      $("planPractice").setAttribute("aria-expanded", "false");
    }
    song = next;
    $("practice").hidden = !song?.score;
    $("resumePractice").hidden = $("forgetPractice").hidden = !song?.practice;
    if (options.hidden) $("practiceGoal").value = String(song?.practice?.goal ?? 3);
    select(bars);
    syncPlan();
  }
  $("planPractice").onclick = () => {
    options.hidden = !options.hidden;
    $("planPractice").setAttribute("aria-expanded", String(!options.hidden));
  };
  $("resumePractice").onclick = () => resume(song.id, song.practice);
  $("savePractice").onclick = async () => {
    if (!bars || !song) return;
    try {
      await ask("songPractice", song.id, bars, Number($("speed").value), Number($("practiceGoal").value));
      toast("已保存练习进度，同一天只计一次");
    } catch (error) { toast(error.message); }
  };
  $("forgetPractice").onclick = async () => {
    if (!confirm("清除这首歌的打卡和练习位置？每日提醒仍会保留。")) return;
    try { await ask("songPractice", song.id, null); } catch (error) { toast(error.message); }
  };
  async function schedule(time) {
    try {
      await ask("songReminder", song.id, sessionId(), time);
      toast(time ? `已设置每天 ${time} 提醒，可在自动化中管理` : "已取消每日提醒");
    } catch (error) { toast(error.message); }
  }
  $("dailyPractice").onclick = () => schedule($("practiceTime").value);
  $("stopPractice").onclick = () => schedule(null);
  let day = new Date().toDateString();
  setInterval(() => {
    const now = new Date().toDateString();
    if (now !== day) { day = now; void reload().catch(() => {}); }
  }, 60000);
  return {
    draw, selection: select,
    library(items) {
      library = items;
      if (song) { song.practice = items.find((s) => s.id === song.id)?.practice; select(bars); }
      home();
    },
    updatePlan(next, enabled) {
      tasks = next;
      brief = enabled;
      syncPlan();
      home();
    },
  };
}
