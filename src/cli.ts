/**
 * 命令行对话：用户消息和到期的定时任务进收件箱（runtime.ts），一次跑一轮，流式打印。
 * 每个会话存成 data/sessions/<id>.jsonl，Langfuse session 是 cli:<id>。
 * 启动时连 MCP 服务（现在只有文件系统，根目录见 fsRoot），它们的工具和内置工具放在一起。
 * 每轮开始前检查上下文大小，超过阈值先折叠（见 compact.ts）；每轮结束后从这一轮里抽取记忆（见 memory.ts）。
 *
 *   npm run chat                    新会话
 *   npm run chat -- --continue      接着最近一个会话
 *   npm run chat -- --session <id>  接着指定会话
 *   npm run chat -- --mode ask      权限模式 ask / auto / full，默认 auto，也可以用 KOMO_MODE（见 permission.ts）
 *
 *   /new        开新会话
 *   /sessions   最近的会话
 *   /compact    马上折叠一次
 *   /memory     看记忆
 *   /mode [m]   看或换权限模式
 *   /tasks      看定时任务
 *   /exit       退出
 */
import { join } from "node:path";
import { createInterface } from "node:readline";
import { compact, compactionSettings, contextTokens, type CompactResult } from "./compact.js";
import { MemoryInjector, stableSystem, turnContext, userTextsOf } from "./context.js";
import { runTurn } from "./loop.js";
import { filesystemServer, fsRoot, loadMcp } from "./mcp.js";
import { extractMemories, Memory, memoryTools, type MemoryEvent } from "./memory.js";
import { brainFromEnv } from "./model.js";
import { Inbox } from "./runtime.js";
import { fmtLocal, repeatLabel, Scheduler, scheduleTools, taskMessage, type Due } from "./schedule.js";
import { MODE_LABEL, MODES, parseAnswer, Permissions, RISK_LABEL, type ApprovalRequest, type Mode } from "./permission.js";
import { bashTool } from "./shell.js";
import { dataDir, SessionStore, type Session } from "./session.js";
import { BUILTIN_TOOLS } from "./tools.js";
import { initTracing, shutdownTracing } from "./trace.js";
import { c, fmtTokens, header, Indenter, link, Spinner, statusLine, toolCallLine, toolResultLines, traceUrl } from "./ui.js";

const argv = process.argv.slice(2);
const brain = brainFromEnv();
const root = fsRoot();
const mcp = await loadMcp([filesystemServer(root)]);
const memory = new Memory(join(dataDir(), "memory"));
const injector = new MemoryInjector(memory);
const extractOn = process.env.KOMO_MEMORY_EXTRACT !== "0";
let currentLine = "";
const memEvents: MemoryEvent[] = [];
const bash = bashTool(root);
const scheduler = new Scheduler(join(dataDir(), "tasks.json"));
const tools = [
  ...BUILTIN_TOOLS,
  ...(bash ? [bash] : []),
  ...memoryTools({
    memory, userTexts: () => [...userTextsOf(session.view().messages), currentLine], sessionId: () => session.id,
    onChange: (e) => memEvents.push(e),
  }),
  ...scheduleTools(scheduler),
  ...mcp.tools,
];
const system = stableSystem({ fsRoot: root, shell: !!bash });
const settings = compactionSettings(brain);
const store = new SessionStore();

const traced = initTracing();
const ui = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
const out = (s: string) => process.stdout.write(s);
const say = (s = "") => out(`${s}\n`);

function openSession(): Session {
  const i = argv.indexOf("--session");
  if (i >= 0 && argv[i + 1]) return store.open(argv[i + 1]);
  if (argv.includes("--continue")) return store.latest() ?? store.create(brain.model.id);
  return store.create(brain.model.id);
}

let session = openSession();
const modeArg = argv[argv.indexOf("--mode") + 1] ?? process.env.KOMO_MODE ?? "auto";
const perms = new Permissions(MODES.includes(modeArg as Mode) ? (modeArg as Mode) : "auto", (req) => askApproval(req));
const spin = new Spinner();
// 刚问过用户的那次调用：结果出来时不再重复打印调用那一行（工具是一个个顺序执行的）
let justAsked = false;
// 折完没变小时置 true，这次启动内不再自动折
let autoCompactOff = false;

const describe = (s: Session) => {
  const v = s.view();
  return `${c.bold(s.id)} · ${s.messageCount} 条消息${v.compaction ? ` · 已折叠，保留 ${v.kept.length} 条原文` : ""} · 上下文 ${fmtTokens(contextTokens(v))} / ${fmtTokens(settings.triggerTokens)}`;
};

function printCompact(r: CompactResult) {
  if (r.status === "done") {
    say(c.magenta(`  ⟳ 折叠 ${r.summarized} 条消息 → 摘要 · 保留 ${r.kept} 条原文 · ${fmtTokens(r.tokensBefore)} → ${fmtTokens(r.tokensAfter)}`) +
      c.gray(` · 追踪 ${link(c.blue(r.traceId.slice(0, 8)), traceUrl(r.traceId))}`));
  } else say(c.gray(`  ⟳ 没折叠：${r.reason}（上下文 ${fmtTokens(r.tokensBefore)}）`));
}

function printMemory(e: MemoryEvent) {
  const via = c.gray(e.via === "tool" ? " · 工具" : " · 轮后抽取");
  if (e.type === "added") say(`  ${c.green("⊕")} ${c.green(`记住 ${e.fact.id}`)} ${e.fact.text}${via}`);
  else if (e.type === "forgot") say(`  ${c.yellow("⊖")} ${c.yellow(`忘掉 ${e.fact.id}`)} ${e.fact.text} ${c.gray(`（${e.reason}）`)}${via}`);
  else say(c.gray(`  ⊘ 没记 ${e.text || "(空)"}：原话里找不到「${e.quote}」${e.via === "tool" ? " · 工具" : " · 轮后抽取"}`));
}

async function runCompact(force: boolean) {
  const spin = new Spinner();
  try {
    spin.start("折叠中");
    const r = await compact({ brain, session, settings, sessionId: `cli:${session.id}`, force });
    spin.stop();
    if (r.status === "skipped" && r.reason === "summary not smaller") autoCompactOff = true;
    if (r.status === "done") injector.reset(); // 摘要里不一定有记忆，下一轮重新放
    if (force || r.status === "done" || r.reason !== "under threshold") printCompact(r);
  } catch (e) {
    spin.stop();
    say(c.red(`  ✗ 折叠失败：${e instanceof Error ? e.message : String(e)}`));
  }
}

const tty = !!process.stdin.isTTY;
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
const PROMPT = `\n${c.cyan(c.bold("›"))} `;
rl.setPrompt(PROMPT);

// 收件箱：每行输入是一条用户消息；定时器每 5 秒把到期的任务放进来
const inbox = new Inbox();
rl.on("line", (l) => inbox.push({ kind: "user", text: l, at: Date.now() }));
rl.on("close", () => inbox.close());
const checkTasks = () => {
  for (const due of scheduler.takeDue()) inbox.push({ kind: "task", due, at: Date.now() });
  inbox.poke();
};
const ticker = setInterval(checkTasks, 5000);
// 输入关了以后，3 分钟内还有任务要到期就再等等（管道输入演示定时任务时用得上）
const SOON_MS = 3 * 60_000;
const keepAlive = () => { const n = scheduler.nextAt(); return !!n && n.getTime() - Date.now() < SOON_MS; };

/** 权限确认：停掉转圈，显示要做什么，读一行回答 */
async function askApproval({ tool, args, risk, mode }: ApprovalRequest) {
  spin.stop();
  say(`  ${c.yellow("?")} ${toolCallLine(tool.name, args, root)}`);
  say(c.gray(`    ${RISK_LABEL[risk]} · 模式 ${mode} · y 允许 · a 本会话都允许 · n 拒绝`));
  rl.setPrompt(`  ${c.yellow("允许？›")} `);
  rl.prompt();
  const raw = (await inbox.takeAnswer()) ?? "n";
  if (!tty) say(raw);
  rl.setPrompt(PROMPT);
  const a = parseAnswer(raw);
  justAsked = true;
  if (a !== "n") spin.start(`运行 ${tool.name}`);
  return a;
}

const home = process.env.HOME ?? "";
const tilde = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const count = (src: string) => tools.filter((t) => t.source === src).length;
const tasksLine = () => {
  const next = scheduler.list()[0];
  return `${scheduler.list().length} 个${next ? ` · 下一个 ${fmtLocal(new Date(next.next))} ${next.prompt}` : ""}`;
};
say();
header("komo", [
  ["模型", brain.model.id],
  ["会话", describe(session)],
  ["工具", `${tools.length} 个 · 内置 ${BUILTIN_TOOLS.length}${bash ? " · bash 1" : ""} · 记忆 ${count("memory")} · 定时 ${count("schedule")}${mcp.connections.map((m) => ` · ${m.name === "fs" ? "文件" : m.name} ${m.tools.length}`).join("")}`],
  ["文件", tilde(root)],
  ["记忆", `${memory.facts.length} 条 · ${extractOn ? "每轮结束后自动整理" : "自动整理已关闭"}`],
  ["定时", tasksLine()],
  ["权限", `${perms.mode} · ${MODE_LABEL[perms.mode]}`],
  ["沙盒", bash ? "bash 只能写文件目录、不能联网（macOS sandbox-exec）" : "不可用，没有 bash 工具"],
  ["追踪", traced ? link(ui!, ui) : "未连接"],
  ["命令", c.gray("/new 新会话  /sessions 会话列表  /compact 折叠  /memory 记忆  /tasks 定时  /mode 权限  /exit 退出")],
]).forEach((l) => say(l));
for (const e of mcp.errors) say(c.red(`    MCP 没连上 ${e}`));
checkTasks(); // komo 没开着时错过的任务，开机先补

/** 跑一轮：用户消息和定时任务都走这里 */
async function turn(user: string, kind: "user" | "task", due?: Due) {
  say();
  if (!autoCompactOff) await runCompact(false);
  const history = session.view().messages;
  currentLine = kind === "user" ? user : "";
  memEvents.length = 0;
  const text = new Indenter(out);
  let textOpen = false, afterTool = false;
  const args = new Map<string, unknown>(); // tool_end 不带参数，从 tool_start 记下来
  const t0 = Date.now();
  spin.start();
  const r = await runTurn({
    brain, system, history, user, context: turnContext({ now: new Date(), memory: injector.next() }), tools, sessionId: `cli:${session.id}`,
    permit: (tool, a) => perms.check(tool, a),
    metadata: { mode: perms.mode, trigger: kind, ...(due ? { task: due.task.id } : {}) },
    tags: kind === "task" ? ["schedule"] : undefined,
    onEvent: (e) => {
      if (e.type === "text") {
        spin.stop();
        if (afterTool) { say(); afterTool = false; }
        textOpen = true; text.write(e.delta); return;
      }
      if (e.type === "tool_start") {
        args.set(e.id, e.args);
        spin.stop();
        if (textOpen) { if (!text.fresh) out("\n"); say(); text.reset(); textOpen = false; }
        spin.start(`运行 ${e.name}`);
        return;
      }
      spin.stop();
      if (!justAsked) say(`  ${e.ok ? c.green("⏺") : c.red("⏺")} ${toolCallLine(e.name, args.get(e.id), root)}`);
      justAsked = false;
      toolResultLines(e.output, e.ok, root).forEach((l, i) => say(`    ${i ? " " : c.gray("⎿")} ${l}`));
      afterTool = true;
      spin.start();
    },
  });
  spin.stop();
  if (textOpen && !text.fresh) out("\n");
  session.appendMessages(r.messages.slice(history.length));
  if (r.error) say(c.red(`  ✗ [${r.stop}] ${r.error}`));
  say();
  say(`  ${statusLine({
    steps: r.steps, ms: Date.now() - t0, input: r.usage.input, cacheRead: r.usage.cacheRead, output: r.usage.output,
    context: contextTokens(session.view()), contextLimit: settings.triggerTokens, traceId: r.traceId, traceUrl: traceUrl(r.traceId),
  })}`);
  // 轮后抽取：定时任务那一轮没有用户的话；这一轮已经用工具记过东西也跳过，免得重复
  if (kind === "user" && extractOn && !r.error && !memEvents.some((e) => e.via === "tool" && e.type !== "rejected")) {
    const spin2 = new Spinner();
    spin2.start("整理记忆");
    try {
      memEvents.push(...await extractMemories({ brain, memory, user, reply: r.reply, sessionId: `cli:${session.id}` }));
    } catch (e) {
      say(c.red(`  ✗ 记忆抽取失败：${e instanceof Error ? e.message : String(e)}`));
    }
    spin2.stop();
  }
  memEvents.forEach(printMemory);
}

/** 斜杠命令；处理了返回 true，/exit 返回 "exit" */
async function command(line: string): Promise<boolean | "exit"> {
  if (line === "/exit") return "exit";
  if (line === "/new") { session = store.create(brain.model.id); autoCompactOff = false; injector.reset(); perms.reset(); say(c.gray(`  新会话 ${session.id}`)); return true; }
  if (line === "/mode" || line.startsWith("/mode ")) {
    const m = line.slice(5).trim() as Mode;
    if (m && !MODES.includes(m)) say(c.red(`  没有这个模式：${m}，可选 ${MODES.join(" / ")}`));
    else if (m) { perms.mode = m; perms.reset(); }
    for (const x of MODES) say(`  ${x === perms.mode ? c.cyan("●") : c.gray("○")} ${x.padEnd(5)} ${c.gray(MODE_LABEL[x])}`);
    return true;
  }
  if (line === "/memory") {
    memory.load();
    if (!memory.facts.length) say(c.gray("  （还没有记忆）"));
    for (const f of memory.facts) say(`  ${c.cyan(f.id)} ${f.text} ${c.gray(`← "${f.quote}" · ${f.date}`)}`);
    say(c.gray(`  ${memory.file}`));
    return true;
  }
  if (line === "/tasks") {
    if (!scheduler.list().length) say(c.gray("  （没有定时任务）"));
    for (const t of scheduler.list()) say(`  ${c.cyan(t.id)} ${fmtLocal(new Date(t.next))} ${c.gray(repeatLabel(t.everyMinutes))} ${t.prompt}`);
    return true;
  }
  if (line === "/sessions") {
    for (const s of store.list().slice(0, 8)) say(`  ${s.id === session.id ? c.cyan("●") : c.gray("○")} ${s.id}  ${c.gray(s.mtime.toLocaleString("zh-CN"))}`);
    return true;
  }
  if (line === "/compact") { say(); await runCompact(true); say(c.gray(`  会话 ${describe(session)}`)); return true; }
  return false;
}

let announcedWait = false;
while (true) {
  if (!inbox.size) rl.prompt();
  const next = await inbox.nextTurn(tty, () => {
    const k = keepAlive();
    if (k && !announcedWait) { announcedWait = true; say(c.gray(`\n  输入已结束，等即将到期的定时任务（${tasksLine()}）`)); }
    return k;
  });
  if (!next) break;
  if (next.kind === "task") {
    if (tty) out("\r\x1b[K\x07"); // 清掉提示符，响一声
    const t = next.due.task;
    say(`  ${c.magenta("⏰")} ${c.magenta(`定时任务 ${t.id}`)} ${c.gray(`${repeatLabel(t.everyMinutes)}${next.due.late >= 2 ? ` · 晚了 ${next.due.late} 分钟` : ""}`)} ${t.prompt}`);
    await turn(taskMessage(next.due), "task", next.due);
    continue;
  }
  const line = next.text.trim();
  if (!tty) say(line);
  if (!line) continue;
  if (next.merged === 1 && line.startsWith("/")) {
    const r = await command(line);
    if (r === "exit") break;
    if (r) continue;
  }
  if (next.merged > 1) say(c.gray(`  ⋯ 合并了排队的 ${next.merged} 条消息`));
  await turn(line, "user");
}
clearInterval(ticker);
rl.close();
await mcp.close();
await shutdownTracing();
