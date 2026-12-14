/**
 * 命令行对话：读一行、跑一轮、流式打印。每个会话存成 data/sessions/<id>.jsonl，Langfuse session 是 cli:<id>。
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
const tools = [
  ...BUILTIN_TOOLS,
  ...(bash ? [bash] : []),
  ...memoryTools({
    memory, userTexts: () => [...userTextsOf(session.view().messages), currentLine], sessionId: () => session.id,
    onChange: (e) => memEvents.push(e),
  }),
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
// 刚问过用户的那次调用：结果出来时不再重复打印调用那一行（工具是一个个顺序执行的）
let justAsked = false;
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

// 一个行队列：主循环和权限确认都从这里读，管道输入时确认的回答也能写在输入里
const queue: string[] = [];
let waiting: ((l: string | null) => void) | null = null;
let closed = false;
rl.on("line", (l) => { if (waiting) { const w = waiting; waiting = null; w(l); } else queue.push(l); });
rl.on("close", () => { closed = true; waiting?.(null); });
const nextLine = (): Promise<string | null> =>
  queue.length ? Promise.resolve(queue.shift()!) : closed ? Promise.resolve(null) : new Promise((r) => { waiting = r; });

/** 权限确认：停掉转圈，显示要做什么，读一行回答 */
async function askApproval({ tool, args, risk, mode }: ApprovalRequest) {
  spin.stop();
  say(`  ${c.yellow("?")} ${toolCallLine(tool.name, args, root)}`);
  say(c.gray(`    ${RISK_LABEL[risk]} · 模式 ${mode} · y 允许 · a 本会话都允许 · n 拒绝`));
  rl.setPrompt(`  ${c.yellow("允许？›")} `);
  rl.prompt();
  const raw = (await nextLine()) ?? "n";
  if (!tty) say(raw);
  rl.setPrompt(PROMPT);
  const a = parseAnswer(raw);
  justAsked = true;
  if (a !== "n") spin.start(`运行 ${tool.name}`);
  return a;
}

const home = process.env.HOME ?? "";
const tilde = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const memToolCount = tools.filter((t) => t.source === "memory").length;
say();
header("komo", [
  ["模型", brain.model.id],
  ["会话", describe(session)],
  ["工具", `${tools.length} 个 · 内置 ${BUILTIN_TOOLS.length}${bash ? " · bash 1" : ""} · 记忆 ${memToolCount}${mcp.connections.map((m) => ` · ${m.name === "fs" ? "文件" : m.name} ${m.tools.length}`).join("")}`],
  ["文件", tilde(root)],
  ["记忆", `${memory.facts.length} 条 · ${extractOn ? "每轮结束后自动整理" : "自动整理已关闭"}`],
  ["权限", `${perms.mode} · ${MODE_LABEL[perms.mode]}`],
  ["沙盒", bash ? "bash 只能写文件目录、不能联网（macOS sandbox-exec）" : "不可用，没有 bash 工具"],
  ["追踪", traced ? link(ui!, ui) : "未连接"],
  ["命令", c.gray("/new 新会话  /sessions 会话列表  /compact 折叠  /memory 记忆  /mode 权限  /exit 退出")],
]).forEach((l) => say(l));
for (const e of mcp.errors) say(c.red(`    MCP 没连上 ${e}`));
while (true) {
  rl.prompt();
  const raw = await nextLine();
  if (raw === null) break;
  const line = raw.trim();
  if (!tty) say(line);
  if (!line) continue;
  if (line === "/exit") break;
  if (line === "/new") { session = store.create(brain.model.id); autoCompactOff = false; injector.reset(); perms.reset(); say(c.gray(`  新会话 ${session.id}`)); continue; }
  if (line === "/mode" || line.startsWith("/mode ")) {
    const m = line.slice(5).trim() as Mode;
    if (m && !MODES.includes(m)) say(c.red(`  没有这个模式：${m}，可选 ${MODES.join(" / ")}`));
    else if (m) { perms.mode = m; perms.reset(); }
    for (const x of MODES) say(`  ${x === perms.mode ? c.cyan("●") : c.gray("○")} ${x.padEnd(5)} ${c.gray(MODE_LABEL[x])}`);
    continue;
  }
  if (line === "/memory") {
    memory.load();
    if (!memory.facts.length) say(c.gray("  （还没有记忆）"));
    for (const f of memory.facts) say(`  ${c.cyan(f.id)} ${f.text} ${c.gray(`← "${f.quote}" · ${f.date}`)}`);
    say(c.gray(`  ${memory.file}`));
    continue;
  }
  if (line === "/sessions") {
    for (const s of store.list().slice(0, 8)) say(`  ${s.id === session.id ? c.cyan("●") : c.gray("○")} ${s.id}  ${c.gray(s.mtime.toLocaleString("zh-CN"))}`);
    continue;
  }
  if (line === "/compact") { say(); await runCompact(true); say(c.gray(`  会话 ${describe(session)}`)); continue; }

  say();
  if (!autoCompactOff) await runCompact(false);
  const history = session.view().messages;
  currentLine = line;
  memEvents.length = 0;
  const text = new Indenter(out);
  let textOpen = false, afterTool = false;
  const args = new Map<string, unknown>(); // tool_end 不带参数，从 tool_start 记下来
  const t0 = Date.now();
  spin.start();
  const r = await runTurn({
    brain, system, history, user: line, context: turnContext({ now: new Date(), memory: injector.next() }), tools, sessionId: `cli:${session.id}`,
    permit: (tool, a) => perms.check(tool, a),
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
  // 轮后抽取：这一轮已经用工具记过东西就跳过，免得重复
  if (extractOn && !r.error && !memEvents.some((e) => e.via === "tool" && e.type !== "rejected")) {
    const spin2 = new Spinner();
    spin2.start("整理记忆");
    try {
      memEvents.push(...await extractMemories({ brain, memory, user: line, reply: r.reply, sessionId: `cli:${session.id}` }));
    } catch (e) {
      say(c.red(`  ✗ 记忆抽取失败：${e instanceof Error ? e.message : String(e)}`));
    }
    spin2.stop();
  }
  memEvents.forEach(printMemory);
}
rl.close();
await mcp.close();
await shutdownTracing();
