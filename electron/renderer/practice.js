// 打卡和每日提醒分开保存。播放、选区和打开曲谱都不会自动打卡。
const barLabel = (p) => p.from === p.to ? `Bar ${p.from}` : `Bars ${p.from}–${p.to}`;
const label = (p) => `第 ${p.from === p.to ? p.from : p.from + "–" + p.to} 小节`;
const summary = (p) => `${label(p)} · ${p.speed}× · 本周 ${p.count}/${p.goal} 天`;

export function createPractice({ $, el, ask, toast, sessionId, resume, reload }) {
  let song, bars, tasks = [], library = [], brief = false;
  const options = $("practiceOptions");
  const reminder = (id) => id && tasks.find((t) => t.practiceSongId === id);
  function home() {
    const box = $("practiceHome");
    const recent = library.filter((s) => s.practice).sort((a,b) => b.practice.at - a.practice.at).slice(0, brief ? 3 : 1);
    if (!recent.length && library.length) recent.push(library.find(s => !s.busy && !s.failed) ?? library[0]);
    box.hidden = !recent.length;
    $("todayCard").hidden = box.hidden && $("brief").hidden;
    const view = JSON.stringify([brief, recent.map((s) => [s.id, s.title, s.busy, s.failed, s.practice, reminder(s.id)?.next])]);
    if (view === box.dataset.view) return;
    box.dataset.view = view;
    box.replaceChildren();
    if (box.hidden) return;
    box.append(el("h3", "practice-heading", recent[0].practice ? "练习进度" : "最近的曲谱"));
    for (const s of recent) {
      const p = s.practice, task = reminder(s.id);
      const row = el("article", "brief-item"), text = el("div", "brief-text");
      const button = el("button", "btn secondary", p ? "接着练" : "打开曲谱");
      button.type = "button";
      button.onclick = () => resume(s.id, p);
      row.append(text, button);
      box.append(row);
      text.append(el("b", null, s.title));
      if (!p) {
        text.append(el("p", null, s.busy ? "正在扒谱，可查看进度" : s.failed ? "部分内容未完成，可打开查看" : "选择一段小节，开始第一次练习。"));
        continue;
      }
      const meter = el("progress");
      meter.max = p.goal;
      meter.value = Math.min(p.count, p.goal);
      meter.setAttribute("aria-label", "本周练习进度");
      const next = task?.next ? " · 下次提醒 " + new Date(task.next).toLocaleString("zh-CN", { month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit" }) : "";
      text.append(el("p", null, summary(p)), meter, el("p", "practice-tip", p.tip), el("small", null, (p.today ? "今天已打卡" : "上次 " + p.days.at(-1)) + next));
    }
  }
  function select(next) {
    bars = next;
    $("savePractice").disabled = !bars;
    $("savePractice").textContent = song?.practice?.today ? "Update" : "Log practice";
    const p = song?.practice;
    $("practiceStatus").textContent = bars
      ? `${barLabel(bars)} · ${$("speed").value}×` + (p ? ` · ${p.count}/${p.goal} days` : "")
      : p ? `Last: ${barLabel(p)} · ${p.speed}× · ${p.count}/${p.goal} days` : "Drag across bars to loop";
    $("resumePractice").title = p ? "Resume at " + barLabel(p) : "";
    $("practiceTip").textContent = bars
      ? `已选${label(bars)}，可以问我这里的指法或节奏。`
      : p?.tip ?? (song?.score ? "点小节号选择一段，按住 Shift 可以多选。" : "处理视频时，仍然可以继续聊天。");
  }
  function syncPlan() {
    const task = reminder(song?.id);
    $("stopPractice").hidden = !task;
    $("dailyPractice").textContent = task ? "Update reminder" : "Set reminder";
    $("planPractice").textContent = task?.enabled && task.schedule?.time ? "Daily at " + task.schedule.time : "Plan";
    if (options.hidden) $("practiceTime").value = task?.schedule?.time || "20:00";
  }
  function draw(next) {
    if (!next?.score || next.id !== song?.id) {
      options.hidden = true;
      $("planPractice").setAttribute("aria-expanded", "false");
    }
    song = next;
    $("practice").hidden = !song?.score;
    $("resumePractice").hidden = $("forgetPractice").hidden = !song?.practice;
    if (options.hidden) $("practiceGoal").value = String(song?.weeklyGoal ?? song?.practice?.goal ?? 3);
    select(bars);
    syncPlan();
  }
  $("practiceGoal").onchange = async () => {
    const id = song.id;
    try {
      await ask("songGoal", id, Number($("practiceGoal").value));
      toast("Weekly goal saved");
    } catch (error) {
      if (song?.id === id) $("practiceGoal").value = String(song.weeklyGoal ?? song.practice?.goal ?? 3);
      toast(error.message);
    }
  };
  $("planPractice").onclick = () => {
    options.hidden = !options.hidden;
    $("planPractice").setAttribute("aria-expanded", String(!options.hidden));
  };
  $("resumePractice").onclick = () => resume(song.id, song.practice);
  $("savePractice").onclick = async () => {
    if (!bars || !song) return;
    try {
      await ask("songPractice", song.id, bars, Number($("speed").value), Number($("practiceGoal").value));
      toast("Progress saved. Each day counts once.");
    } catch (error) { toast(error.message); }
  };
  $("forgetPractice").onclick = async () => {
    if (!confirm("Clear practice history and position for this song? Daily reminders will stay on.")) return;
    try { await ask("songPractice", song.id, null); } catch (error) { toast(error.message); }
  };
  async function schedule(time) {
    try {
      await ask("songReminder", song.id, sessionId(), time);
      toast(time ? `Daily reminder set for ${time}` : "Daily reminder canceled");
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
