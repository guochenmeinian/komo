const filesystemActions = {
  read_file: "读取文件",
  read_text_file: "读取文件",
  read_media_file: "读取文件",
  read_multiple_files: "读取多个文件",
  write_file: "写入文件",
  edit_file: "修改文件",
  move_file: "移动文件",
  get_file_info: "查看文件信息",
  create_directory: "创建目录",
  list_directory: "查看目录",
  list_directory_with_sizes: "查看目录",
  directory_tree: "查看目录结构",
  search_files: "搜索文件",
  list_allowed_directories: "查看工作区",
};

const actions = {
  bash: "运行命令",
  calculate: "计算",
  get_time: "查看时间",
  remember: "更新记忆",
  forget: "删除记忆",
  schedule_task: "设置定时任务",
  list_tasks: "查看定时任务",
  cancel_task: "取消定时任务",
  komo_native__codex__command: "运行项目命令",
  komo_native__codex__changes: "修改项目文件",
  komo_native__codex__mcp: "调用应用工具",
  komo_native__claude__Bash: "运行项目命令",
  komo_native__claude__Read: "读取文件",
  komo_native__claude__Glob: "查找文件",
  komo_native__claude__Grep: "搜索项目内容",
  komo_native__claude__Write: "写入文件",
  komo_native__claude__Edit: "修改文件",
};

const clip = (s, n = 60) => { s = String(s).replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const shortPath = (p) => { const parts = String(p).split(/[/\\]/).filter(Boolean); return p === "." || !parts.length ? "工作目录" : parts.length > 2 && /^([/~]|[A-Za-z]:)/.test(p) ? "…/" + parts.slice(-2).join("/") : parts.join("/"); };
const quoted = (s) => `“${clip(s, 40)}”`;

const arrangementSteps = { list:"查看谱面版本", fork:"新建谱面版本", patch:"改和弦", diff:"比较版本", validate:"检查和弦", preview:"预览版本", apply:"采用版本", revert:"恢复原版" };
const backingSteps = { start:"准备伴奏", choose:"选择素材来源", status:"查看伴奏进度", update:"更新伴奏任务", propose:"等待确认素材链接", confirm:"已选定素材版本", acquired:"已取得素材", wait:"伴奏等素材", finish:"伴奏做好了", cancel:"取消伴奏任务" };
const bookName = (a) => a.book ? `《${clip(String(a.book).replace(/\.pdf$/i, ""), 30)}》` : "当前文档";

const barRange = (a) => a.from_bar == null && a.to_bar == null ? "" : a.from_bar === a.to_bar ? ` 第 ${a.from_bar} 小节` : ` 第 ${a.from_bar ?? 1}–${a.to_bar ?? "末"} 小节`;

/** 一步写成「动作 + 对象」，像 Claude / Codex 的「Read src/app.ts」「Searched for vite」 */
const verbs = {
  read: (a) => `读取 ${shortPath(a.path)}`,
  write: (a) => `写入 ${shortPath(a.path)}`,
  edit: (a) => `修改 ${shortPath(a.path)}`,
  ls: (a) => `查看 ${shortPath(a.path ?? ".")}`,
  find: (a) => `查找 ${clip(a.pattern ?? "文件", 40)}${a.path && a.path !== "." ? ` · ${shortPath(a.path)}` : ""}`,
  grep: (a) => `搜索 ${quoted(a.pattern ?? "")}${a.path && a.path !== "." ? ` · ${shortPath(a.path)}` : ""}`,
  bash: (a) => `运行 ${clip(a.command ?? "命令")}`,
  web_search: (a) => `搜索网页 ${quoted(a.query ?? "")}`,
  web_fetch: (a) => { try { return `打开 ${new URL(a.url).host}`; } catch { return "打开网页"; } },
  memory: (a) => a.action === "forget" ? "忘掉记忆" : "查看记忆",
  find_tool: (a) => a.query ? `找工具 ${quoted(a.query)}` : "找工具",
  delegate: (a) => `交给助手 ${quoted(a.task ?? "")}`,
  trigger: () => "设置自动化",
  check_back: () => "约好稍后回来看",
  skill_read: (a) => `查看技能 ${clip(a.name ?? "", 30)}`,
  skill_save: (a) => `${{ create: "写下技能", delete: "删除技能", undo: "撤销技能改动" }[a.action] ?? "更新技能"} ${clip(a.title ?? a.name ?? "", 30)}`,
  daily_brief: (a) => ({ show: "查看简报", add_source: `简报里加上 ${clip(a.label ?? a.path ?? a.tool ?? "来源", 24)}`, remove_source: "从简报里去掉来源", check_now: "检查简报来源" })[a.action] ?? "设置简报",
  show_file: (a) => `展示 ${shortPath(a.path)}`,
  show_chart: (a) => `画图 ${quoted(a.title ?? "")}`,
  wait_until: () => "等一个变化",
  song_transcribe: (a) => a.redo ? "重新扒谱" : a.source ? `扒谱 ${clip(String(a.source).replace(/^https?:\/\/(www\.)?/, "").split("/").at(-1), 40)}` : "接着扒谱",
  video_fetch: () => "获取视频原件",
  song_search: (a) => `找视频 ${clip([a.artist, a.song, a.version].filter(Boolean).join(" "), 40)}`,
  song_stop: () => "停止扒谱",
  song_list: () => "查看曲谱库",
  song_read: (a) => `看谱${barRange(a)}`,
  song_edit: (a) => a.undo ? "撤销改谱" : `改谱 第 ${[...new Set((Array.isArray(a.edits) ? a.edits : []).map((e) => e?.bar))].join("、")} 小节`,
  song_loop: (a) => `循环${barRange(a)}`,
  song_rehear: (a) => `重听${barRange(a)}`,
  use_tool: () => "调用应用工具",
  score_read: () => "读谱",
  document_read: (a) => ({
    find_tab:"查找本地吉他谱", open_tab:"打开吉他谱",
    list: "查看有哪些教材", outline: `看目录 ${bookName(a)}`, search: `在${bookName(a)}里搜 ${quoted(a.query ?? "")}`,
    search_library: `搜索笔记和教材 ${quoted(a.query ?? "")}`, view: `看${bookName(a)}${a.page ? ` 第 ${a.page} 页` : "这一页"}`,
  })[a.action] ?? "查资料",
  arrangement: (a) => arrangementSteps[a.action] ?? "编配",
  backing_task: (a) => backingSteps[a.action] ?? "伴奏任务",
  score_to_chart: () => "转成和弦谱",
  read_result: () => "接着看上一步的结果",
  search_result: (a) => `在上一步的结果里找 ${quoted(a.query ?? "")}`,
  trigger_info: () => "查看自动化",
  delete_trigger: () => "删除自动化",
  list_waits: () => "查看在等的事",
  cancel_wait: () => "不再等",
  chart_create: () => "做成和弦谱",
  chart_write: (a) => a.undo ? "撤销写谱" : `写进吉他谱${Array.isArray(a.bars) && a.bars.length ? ` ${a.bars.length} 小节` : ""}`,
  practice_open: (a) => `设好伴奏${barRange({ from_bar:a.from, to_bar:a.to })}`,
  chart_search: (a) => `在 iReal Pro 论坛查找 ${quoted(a.title ?? "")}`,
  ireal_search: (a) => `找和弦谱 ${quoted(a.query ?? "")}`,
  song_listen: (a) => `听原声${barRange(a)}`,
};

/** 外部引擎叫 Komo 工具时包了一层：还原成工具名和它自己的参数 */
export function ownCall(name, args) {
  const own = /^komo_native__(?:codex__(?:agents_|komo_)?|claude__mcp__komo__|pi-rpc__)(.+)$/.exec(name)?.[1];
  if (!own || Object.hasOwn(actions, name)) return { name, args };
  return { name:own, args:args?.arguments && typeof args.arguments === "object" && args.server ? args.arguments : args };
}
export function toolLabel(name, args) {
  name = name.replace(/^komo_native__pi-rpc__/, "");
  args = args ?? {};
  if (name === "use_tool" && typeof args.name === "string") return toolLabel(args.name, args.arguments);
  if (Object.hasOwn(verbs, name)) return verbs[name](args);
  const own = ownCall(name, args);
  if (own.name !== name) return toolLabel(own.name, own.args);
  const mcp = /^([^_]+)__(.+)$/.exec(name);
  if (mcp && !name.startsWith("komo_native__") && !name.startsWith("fs__")) return `${mcp[1]} · ${mcp[2].replace(/^[^-]+-/, "").replace(/[-_]/g, " ")}`;
  const label = name.startsWith("fs__") ? filesystemActions[name.slice(4)] || "操作文件"
    : Object.hasOwn(actions, name) ? actions[name] : name;
  const path = args.destination ?? args.path ?? args.file_path ?? args.changes?.[0]?.path;
  return typeof path === "string" ? `${label} ${shortPath(path)}` : typeof args.command === "string" ? `${label} ${clip(args.command)}` : label;
}

export function approvalTarget(name, args, root) {
  name = name.replace(/^komo_native__pi-rpc__/, "");
  if (name.startsWith("fs__") || args?.file_path) {
    const path = workspaceFile(args, root);
    return path?.includes("/") ? path : "";
  }
  if (args?.networkApprovalContext?.host) return args.networkApprovalContext.host;
  if (typeof args?.command === "string") return args.command;
  return Object.hasOwn(actions, name) ? "" : name;
}

export function workspaceFile(args, root) {
  if (!args || !root) return null;
  const prefix = root.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  for (const target of [args.destination, args.path, args.source, args.file_path]) {
    if (typeof target !== "string") continue;
    const path = target.replaceAll("\\", "/");
    if (!path.startsWith(prefix)) continue;
    const relativePath = path.slice(prefix.length);
    if (relativePath && relativePath.split("/").every((part) => part && !part.startsWith("."))) return relativePath;
  }
  return null;
}

export function producedFiles(name, args, root) {
  name = name.replace(/^komo_native__pi-rpc__/, "");
  if (name === "komo_native__codex__changes" && Array.isArray(args?.changes)) {
    return [...new Set(args.changes.flatMap((change) => {
      if (change?.kind?.type === "delete") return [];
      const target = change?.kind?.move_path || change?.path;
      if (typeof target !== "string") return [];
      const absolute = /^[/\\]|^[A-Za-z]:/.test(target) ? target : `${root}/${target}`;
      const file = workspaceFile({ path: absolute }, root);
      return file ? [file] : [];
    }))];
  }
  if (name === "write" || name === "edit") {
    if (typeof args?.path !== "string") return [];
    const absolute = /^[/\\~]|^[A-Za-z]:/.test(args.path) ? args.path : `${root}/${args.path.replace(/^(\.\/)+/, "")}`;
    const file = workspaceFile({ path: absolute }, root);
    return file ? [file] : [];
  }
  if (["fs__write_file", "fs__edit_file", "komo_native__claude__Write", "komo_native__claude__Edit"].includes(name)) {
    const file = workspaceFile(args, root);
    return file ? [file] : [];
  }
  return [];
}

export const sessionStatus = {
  approval: "等你确认",
  running: "进行中",
  queued: "排队中",
  completed: "已完成",
  failed: "未完成",
  interrupted: "执行中断 · 待核对",
};

// A transport failure can lose the receipt after the server has already accepted the send.
const unconfirmed = new Map();
export async function submitOnce(sessionId, text, send) {
  const previous = unconfirmed.get(sessionId);
  const sendId = previous?.text === text ? previous.sendId : crypto.randomUUID();
  try {
    const result = await send(sendId);
    unconfirmed.delete(sessionId);
    return result;
  } catch (error) {
    unconfirmed.set(sessionId, { text, sendId });
    throw error;
  }
}

export function renderOutbox({ state, log, rows, el, append, userBubble, cancel, review, retry, draft, open }) {
  const sessionId = state.session.id;
  for (const card of log.querySelectorAll(".turn-review")) {
    if (!state.reviews.some((r) => r.turnId === card.dataset.turn)) card.remove();
  }
  for (const item of state.reviews) {
    if (log.querySelector(`.turn-review[data-turn="${item.turnId}"]`)) continue;
    const interrupted = item.state === "interrupted";
    const card = el("section", "ask-card turn-review");
    card.dataset.turn = item.turnId;
    const actions = el("div", "btns");
    const copy = el("button", "btn quiet", "放回输入框");
    // 随消息附带的选区内容是给模型看的，这里只显示用户说的话
    const said = item.text.split("\n\n[komo selection]\n")[0];
    copy.onclick = () => draft(said);
    const done = el("button", "btn secondary", interrupted ? "已核对" : "已知晓");
    const act = async (action) => {
      for (const button of actions.children) button.disabled = true;
      try {
        await action(item.turnId, sessionId);
      } catch {
        for (const button of actions.children) button.disabled = false;
      }
    };
    done.onclick = () => act(review);
    actions.append(copy, done);
    if (item.canRetry) {
      const again = el("button", "btn primary", "重试");
      again.onclick = () => act(retry);
      actions.append(again);
    }
    card.append(el("div", "t", interrupted ? "执行中断" : "本轮未完成"),
      el("div", "q", said), el("div", "approval-target", item.error || "请检查执行记录。"));
    const last = item.events.findLast((e) => e.type === "tool_start");
    const result = last && item.events.findLast((e) => e.type === "tool_end" && e.id === last.id);
    const notes = [];
    if (last && last.name !== "use_tool") notes.push(`最近操作 · ${toolLabel(last.name, last.args)}（${result ? result.ok ? "返回成功" : "返回错误" : "结果未知"}）`);
    if (last && item.canRetry) notes.push("重试会重新执行整条消息，已完成的操作可能重复。");
    if (interrupted) notes.push("核对后，排队的消息会继续执行。");
    if (notes.length) card.append(el("div", "approval-target", notes.join("\n")));
    card.append(actions);
    append(card);
  }
  const blocked = state.queue.length && state.waitingOn && !state.reviews.some((r) => r.state === "interrupted");
  const link = log.querySelector(".queue-wait");
  if (!blocked || link?.dataset.session !== state.waitingOn) link?.remove();
  if (blocked && !link?.isConnected) {
    const jump = el("button", "queue-wait btn quiet", "另一段对话正等你确认 · 前往处理");
    jump.dataset.session = state.waitingOn;
    jump.onclick = () => open(state.waitingOn).catch(() => {});
    append(jump);
  }
  if (rows.length === state.queue.length && state.queue.every((e, i) => rows[i].dataset.send === e.sendId)) return;
  for (const row of rows.splice(0)) row.remove();
  for (const { text, sendId } of state.queue) {
    const row = userBubble(text, true);
    row.dataset.send = sendId;
    const remove = el("button", "withdraw", "撤回");
    remove.onclick = () => cancel(sendId, sessionId).catch(() => {});
    row.querySelector(".when").append(remove);
    rows.push(row);
  }
}
