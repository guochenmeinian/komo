// 每日简报：首页上的一张卡片，和设置里的一页。内容由 src/runtime/brief.ts 给。

/** 没有要看的就整张不出现 */
export function renderBrief(box, brief, { el, icon, stamp, call, draft, openSettings, toast }) {
  box.textContent = "";
  box.hidden = !brief?.enabled || (!brief.items.length && !brief.troubles.length);
  if (box.hidden) return;
  const head = el("div", "brief-head");
  const iconBtn = (name, label, onClick) => {
    const b = el("button", "icon-btn sm");
    b.type = "button"; b.title = label; b.setAttribute("aria-label", label);
    b.append(icon(name, 14));
    b.onclick = onClick;
    return b;
  };
  const refresh = iconBtn("refresh", "现在再检查一次", () => void call("briefCheck").catch(() => {}));
  refresh.disabled = brief.checking;
  head.append(el("h3", null, "今天"), el("span", "brief-time", brief.checking ? "正在检查…" : brief.checkedAt ? `${stamp(brief.checkedAt)} 更新` : ""), refresh, iconBtn("settings", "简报设置", openSettings));
  box.append(head);
  for (const item of brief.items) {
    const row = el("article", "brief-item");
    const text = el("div", "brief-text");
    const title = el("b", null, item.title);
    if (item.link) {
      const a = el("a", "brief-link");
      a.href = item.link; a.target = "_blank"; a.rel = "noopener"; a.title = "打开原文"; a.setAttribute("aria-label", "打开原文");
      a.append(icon("external", 12));
      title.append(a);
    }
    text.append(title, el("p", null, item.why), el("small", null, item.source));
    if (item.draft) {
      const d = el("details", "brief-draft");
      const copy = el("button", "brief-copy", "复制");
      copy.type = "button";
      copy.onclick = async () => { try { await navigator.clipboard.writeText(item.draft); copy.textContent = "已复制"; } catch { toast("没能复制，请手动选中"); } };
      d.append(el("summary", null, "回复草稿"), el("p", null, item.draft), copy);
      text.append(d);
    }
    const start = el("button", "btn secondary", "处理");
    start.type = "button";
    start.onclick = () => draft(`帮我处理这件事：${item.title}\n${item.why}${item.link ? `\n${item.link}` : ""}`);
    row.append(text, start, iconBtn("check", "完成，不再显示", () => void call("briefClose", item.id).catch(() => {})));
    box.append(row);
  }
  for (const t of brief.troubles) {
    const row = el("div", "brief-trouble");
    row.append(icon("alert", 13), el("span", null, `${t.label}没读到：${t.error}`));
    box.append(row);
  }
}

export function briefPage(brief, { el, row, card, group, switchEl, button, textInput, pageHead, call, toast, stamp, setUp }) {
  const run = (action, ...args) => call(action, ...args).catch((e) => toast(e.message));
  const time = textInput(brief.time, "08:00", "time");
  time.setAttribute("aria-label", "每天第一次检查的时间");
  time.onchange = () => time.value && void run("briefConfigure", { time: time.value });
  const main = group("每日简报", "每天到点看一遍下面这些来源，之后每小时一次。只有要紧的才写进首页的卡片，没有就不打扰你。");
  main.append(card(
    row({ title: "打开简报", sub: brief.sources.length ? "" : "先加一个来源才会开始检查。", control: switchEl(brief.enabled, (on) => void run("briefConfigure", { enabled: on }), "打开简报") }),
    row({ title: "开始时间", control: time }),
  ));
  const list = group("来源", "只读，Komo 不会替你回信或改东西。自动检查一天最多用 8 次模型，没有新内容时不用。",
    brief.sources.length ? button(brief.checking ? "正在检查…" : "立即检查", "secondary", () => void run("briefCheck")) : null);
  const rows = brief.sources.map((s) => row({ title: s.label, sub: s.from, control: button("删除", "quiet", () => void run("briefRemoveSource", s.id)) }));
  rows.push(row({ title: "添加来源", sub: "可以是一个本地文件（比如 todo.md），也可以是已连接的应用。", control: button("告诉 Komo", "secondary", setUp) }));
  list.append(card(...rows));
  const parts = [pageHead("每日简报"), main, list];
  if (brief.troubles.length || brief.checkedAt) {
    const last = group("上次检查");
    last.append(card(row({ title: brief.checkedAt ? stamp(brief.checkedAt) : "", sub: brief.troubles.length ? brief.troubles.map((t) => `${t.label}：${t.error}`).join("\n") : brief.items.length ? `有 ${brief.items.length} 条在首页` : "没有要紧的事" })));
    parts.push(last);
  }
  return parts;
}
