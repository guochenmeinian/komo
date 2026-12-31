// 设置里的「技能」页。内容由 src/memory/skills.ts 给。

import { md } from "./render.js";

/** 展开着的技能；页面会整张重画，记在外面 */
const open = new Set();
/** 刚删掉的那个，留一行可以找回 */
let removed = null;

export function skillsPage({ autoLearn, list }, { el, row, card, group, switchEl, button, pageHead, call, toast, teach }) {
  const run = (action, ...args) => call(action, ...args).catch((e) => toast(e.message));
  const learn = group("学习");
  learn.append(card(
    row({ title: "自动学习", sub: "任务达到 8 步后复盘，保存时通知你。", control: switchEl(autoLearn, (on) => void run("skillAutoLearn", on), "自动学习") }),
    row({ title: "添加技能", control: button("从对话添加", "secondary", teach) }),
  ));
  const all = group(`已添加${list.length ? ` · ${list.length}` : ""}`);
  if (removed && !list.some((s) => s.name === removed.name)) {
    const { name, title } = removed;
    all.append(card(row({ title: `已删除「${title}」`, control: button("找回", "secondary", () => void run("skillUndo", name, "")) })));
  }
  if (!list.length) { all.append(card(row({ title: "还没有技能" }))); return [pageHead("技能"), learn, all]; }
  all.append(card(...list.map((s) => {
    const item = el("details", "skill-item");
    item.open = open.has(s.name);
    item.ontoggle = () => { if (item.open) open.add(s.name); else open.delete(s.name); };
    const head = el("summary");
    const toggle = switchEl(s.enabled, (on) => void run("skillSet", s.name, on), `使用技能 ${s.title}`);
    toggle.addEventListener("click", (e) => e.stopPropagation());
    head.append(row({ title: s.title, sub: s.description, control: toggle }));
    const foot = el("div", "skill-foot");
    foot.append(el("span", null, `${s.updated}`),
      button("撤销上次改动", "quiet", () => void run("skillUndo", s.name)),
      button("删除", "quiet", () => { removed = s; void run("skillRemove", s.name); }));
    const body = el("div", "skill-body md");
    body.innerHTML = md(s.body);
    item.append(head, body, foot);
    return item;
  })));
  return [pageHead("技能"), learn, all];
}
