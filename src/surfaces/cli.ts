/**
 * 命令行界面：读一行送进 App（runtime/app.ts），把 App 的事件流式打印出来。网页界面见 server.ts，两者用同一个核心。
 * 每个会话存成 data/sessions/<id>.jsonl，Langfuse session 是 cli:<id>。
 *
 *   npm run chat                    新会话
 *   npm run chat -- --continue      接着最近一个会话
 *   npm run chat -- --session <id>  接着指定会话
 *   npm run chat -- --mode ask      权限模式 ask / auto / full，默认 auto，也可以用 KOMO_MODE（见 tools/permission.ts）
 *
 *   /new        开新会话
 *   /sessions   最近的会话
 *   /compact    马上折叠一次
 *   /memory     看记忆
 *   /mode [m]   看或换权限模式
 *   /tasks      看定时任务
 *   /exit       退出
 */
import { createInterface } from "node:readline";
import { appFromEnv } from "../runtime/from-env.js";
import type { AppEvent } from "../runtime/events.js";
import { contextTokens, type CompactResult } from "../harness/compact.js";
import { DRIVERS } from "../shared/engine-id.js";
import type { MemoryEvent } from "../memory/store.js";
import { MODE_LABEL, MODES, parseAnswer, RISK_LABEL, type Mode } from "../tools/permission.js";
import { fmtLocal, ruleLabel } from "../runtime/schedule.js";
import type { Session } from "../runtime/session.js";
import { BUILTIN_TOOLS } from "../tools/tool.js";
import { initTracing, shutdownTracing } from "../shared/trace.js";
import { c, fmtTokens, header, Indenter, link, Spinner, statusLine, toolCallLine, toolResultLines, traceUrl } from "./cli-ui.js";

const argv = process.argv.slice(2);
const { app, mcp } = await appFromEnv("cli", {
  mode: argv[argv.indexOf("--mode") + 1] ?? process.env.KOMO_MODE,
  session: (store) => {
    const i = argv.indexOf("--session");
    if (i >= 0 && argv[i + 1]) return store.open(argv[i + 1]);
    if (argv.includes("--continue")) return store.latest() ?? undefined;
  },
});
const root = app.workspaceOf(app.session);
const traced = initTracing();
const ui = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
const out = (s: string) => process.stdout.write(s);
const say = (s = "") => out(`${s}\n`);
const tty = !!process.stdin.isTTY;
const spin = new Spinner();

const describe = (s: Session) => {
  const v = s.view();
  return `${c.bold(s.id)} · ${s.messageCount} 条消息${v.compaction ? ` · 已折叠，保留 ${v.kept.length} 条原文` : ""} · 上下文 ${fmtTokens(contextTokens(v))} / ${fmtTokens(app.settingsOf().triggerTokens)}`;
};

function printCompact(r: CompactResult) {
  if (r.status === "done") {
    say(c.magenta(`  ⟳ 折叠 ${r.summarized} 条消息 → 摘要 · 保留 ${r.kept} 条原文 · ${fmtTokens(r.tokensBefore)} → ${fmtTokens(r.tokensAfter)}`) +
      c.gray(` · 追踪 ${link(c.blue(r.traceId.slice(0, 8)), traceUrl(r.traceId))}`));
  } else say(c.gray(`  ⟳ 没折叠：${r.reason}（上下文 ${fmtTokens(r.tokensBefore)}）`));
}

function printMemory(e: MemoryEvent) {
  const via = c.gray(e.via === "tool" ? " · 工具" : " · 轮后抽取");
  if (e.type === "added") say(`  ${c.green("⊕")} ${c.green(e.fact.topic ? `记到 ${e.fact.topic}` : "记住")} ${e.fact.text}${via}`);
  else if (e.type === "forgot") say(`  ${c.yellow("⊖")} ${c.yellow("忘掉")} ${e.fact.text} ${c.gray(`（${e.reason}）`)}${via}`);
  else say(c.gray(`  ⊘ 没记 ${e.text || "(空)"}：原话里找不到「${e.quote}」${via}`));
}

const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
const PROMPT = `\n${c.cyan(c.bold("›"))} `;
rl.setPrompt(PROMPT);
rl.on("line", (l) => app.post(l));
rl.on("close", () => app.inbox.close());

// 一轮里的显示状态
let text = new Indenter(out);
let textOpen = false, afterTool = false;
// 刚问过用户的那次调用：结果出来时不再重复打印调用那一行（工具是一个个顺序执行的）
let justAsked = false;

async function onEvent(e: AppEvent) {
  switch (e.type) {
    case "input":
      if (!tty) say(e.text);
      if (e.merged > 1) say(c.gray(`  ⋯ 合并了排队的 ${e.merged} 条消息`));
      return;
    case "turn_start":
      if (e.kind === "task" && e.due) {
        if (tty) out("\r\x1b[K\x07"); // 清掉提示符，响一声
        const t = e.due.task;
        say(`  ${c.magenta("⏰")} ${c.magenta(`自动化 ${t.id}`)} ${c.gray(`${ruleLabel(t)}${e.due.late >= 2 ? ` · 晚了 ${e.due.late} 分钟` : ""}`)} ${t.prompt}`);
      }
      say();
      text = new Indenter(out); textOpen = false; afterTool = false;
      spin.start();
      return;
    case "status":
      if (e.label) spin.start(e.label); else spin.stop();
      return;
    case "compact":
      spin.stop();
      if (e.force || e.result.status === "done" || e.result.reason !== "under threshold") printCompact(e.result);
      if (!e.force) spin.start();
      return;
    case "text":
      spin.stop();
      if (afterTool) { say(); afterTool = false; }
      if (e.replace && !text.fresh) out("\n"); // 终端里收不回已经打出来的字，另起一行
      textOpen = true; text.write(e.delta);
      return;
    case "tool_start":
      spin.stop();
      if (textOpen) { if (!text.fresh) out("\n"); say(); text.reset(); textOpen = false; }
      spin.start(`运行 ${e.name}`);
      return;
    case "tool_end":
      spin.stop();
      if (!justAsked) say(`  ${e.ok ? c.green("⏺") : c.red("⏺")} ${toolCallLine(e.name, e.args, root)}`);
      justAsked = false;
      toolResultLines(e.output, e.ok, root).forEach((l, i) => say(`    ${i ? " " : c.gray("⎿")} ${l}`));
      afterTool = true;
      spin.start();
      return;
    case "approval": {
      spin.stop();
      say(`  ${c.yellow("?")} ${toolCallLine(e.tool, e.args, root)}`);
      say(c.gray(`    ${RISK_LABEL[e.risk]} · y 允许 · ${e.once ? "" : "a 本会话都允许 · "}n 拒绝`));
      rl.setPrompt(`  ${c.yellow("允许？›")} `);
      rl.prompt();
      const raw = (await app.inbox.takeAnswer()) ?? "n";
      if (!tty) say(raw);
      rl.setPrompt(PROMPT);
      const a = parseAnswer(raw);
      justAsked = true;
      if (a !== "n") spin.start(`运行 ${e.tool}`);
      app.answer(e.id, a);
      return;
    }
    case "turn_end":
      spin.stop();
      if (textOpen && !text.fresh) out("\n");
      if (e.error) say(c.red(`  ✗ [${e.stop}] ${e.error}`));
      say();
      say(`  ${statusLine({
        steps: e.steps, ms: e.ms, input: e.usage.input, cacheRead: e.usage.cacheRead, output: e.usage.output,
        context: e.context, contextLimit: e.contextLimit, traceId: e.traceId, traceUrl: traceUrl(e.traceId),
      })}`);
      return;
    case "memory":
      printMemory(e.event);
      return;
    case "skill":
      say(c.gray(`  ${{ created: "学会了", updated: "更新了技能", deleted: "删掉了技能" }[e.event.action]}：${e.event.title}`));
      return;
    case "error":
      spin.stop();
      say(c.red(`  ✗ ${e.message}`));
      return;
  }
}
app.on((e) => { void onEvent(e); });

const tasksLine = () => {
  const list = app.scheduler.list();
  return `${list.length} 个${list[0] ? ` · 下一个 ${(list[0].next ? fmtLocal(new Date(list[0].next)) : "—")} ${list[0].name}` : ""}`;
};

/** 斜杠命令；处理了返回 true，/exit 返回 "exit" */
async function command(line: string): Promise<boolean | "exit"> {
  if (line === "/exit") return "exit";
  if (line === "/new") { app.newSession(); say(c.gray(`  新会话 ${app.session.id}`)); return true; }
  if (line === "/engine" || line.startsWith("/engine ")) {
    const requested = line.slice(7).trim();
    try { if (requested) app.setEngine(requested); } catch (error) { say(c.red(String(error))); }
    for (const engine of new Set([...DRIVERS, ...Object.keys(app.engines)])) {
      say(`  ${engine === app.engineFor() ? "●" : "○"} ${engine} · ${app.labelOf(engine)}${app.engines[engine] ? "" : "（未安装或未配置）"}`);
    }
    return true;
  }
  if (line === "/mode" || line.startsWith("/mode ")) {
    const m = line.slice(5).trim() as Mode;
    if (m && !MODES.includes(m)) say(c.red(`  没有这个模式：${m}，可选 ${MODES.join(" / ")}`));
    else if (m) app.setMode(m);
    for (const x of MODES) say(`  ${x === app.perms.mode ? c.cyan("●") : c.gray("○")} ${x.padEnd(5)} ${c.gray(MODE_LABEL[x])}`);
    return true;
  }
  if (line === "/memory") {
    if (!app.memory.all.length) say(c.gray("  （还没有记忆）"));
    for (const f of app.memory.all) say(`  ${c.cyan(f.id)} ${f.text} ${c.gray(`· ${f.date}${f.until ? ` · 到 ${f.until}` : ""}`)}`);
    say(c.gray(`  ${app.memory.file}`));
    return true;
  }
  if (line === "/tasks") {
    if (!app.scheduler.list().length) say(c.gray("  （没有定时任务）"));
    for (const t of app.scheduler.list()) say(`  ${c.cyan(t.id)} ${(t.next ? fmtLocal(new Date(t.next)) : t.enabled ? "等待中" : "已暂停")} ${c.gray(ruleLabel(t))} ${t.prompt}`);
    return true;
  }
  if (line === "/sessions") {
    for (const s of app.store.list().slice(0, 8)) say(`  ${s.id === app.session.id ? c.cyan("●") : c.gray("○")} ${s.id}  ${c.gray(s.mtime.toLocaleString("zh-CN"))}`);
    return true;
  }
  if (line === "/compact") {
    try { await app.compactNow(); say(c.gray(`  会话 ${describe(app.session)}`)); } catch (error) { say(c.red(String(error))); }
    return true;
  }
  return false;
}

const home = process.env.HOME ?? "";
const tilde = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const count = (src: string) => app.tools.filter((t) => t.source === src).length;
say();
header("komo", [
  ["引擎", app.labelOf(app.engineFor())],
  ["模型", app.brainOf()?.model.id ?? "使用引擎的模型设置"],
  ["会话", describe(app.session)],
  ["工具", `${app.tools.length} 个 · 文件 ${count("workspace")}${app.hasBash ? " · bash 1" : ""} · 联网 ${count("web")} · 内置 ${BUILTIN_TOOLS.length} · 记忆 ${count("memory")} · 定时 ${count("schedule")}${mcp.connections.map((m) => ` · ${m.name} ${m.tools.length}`).join("")}`],
  ["目录", tilde(root)],
  ["记忆", `${app.memory.all.length} 条 · ${app.extract ? "每满六轮或暂停两分钟后自动整理" : "自动整理已关闭"}`],
  ["定时", tasksLine()],
  ["权限", `${app.perms.mode} · ${MODE_LABEL[app.perms.mode]}`],
  ["沙盒", app.hasBash ? "bash 只能写工作目录、不能联网、读不了凭据（macOS sandbox-exec）" : "不可用，没有 bash 工具"],
  ["追踪", traced ? link(ui!, ui) : "未连接"],
  ["命令", c.gray("/new 新会话  /engine 引擎  /sessions 会话  /compact 折叠  /memory 记忆  /tasks 定时  /mode 权限  /exit 退出")],
]).forEach((l) => say(l));
for (const e of mcp.errors) say(c.red(`    MCP 没连上 ${e}`));

// 输入关了以后，3 分钟内还有任务要到期就再等等（管道输入演示定时任务时用得上）
const SOON_MS = 3 * 60_000;
let announcedWait = false;
await app.run({
  merge: tty, // 管道输入一行一轮，方便写脚本
  command,
  idle: () => { if (!app.inbox.size) rl.prompt(); },
  keepAlive: () => {
    const n = app.scheduler.nextAt((task) => !task.target);
    const k = !!n && n.getTime() - Date.now() < SOON_MS;
    if (k && !announcedWait) { announcedWait = true; say(c.gray(`\n  输入已结束，等即将到期的定时任务（${tasksLine()}）`)); }
    return k;
  },
});
rl.close();
await mcp.close();
await shutdownTracing();
