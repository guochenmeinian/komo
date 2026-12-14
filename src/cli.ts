/**
 * 命令行对话：读一行、跑一轮、流式打印。每个会话存成 data/sessions/<id>.jsonl，Langfuse session 是 cli:<id>。
 * 启动时连 MCP 服务（现在只有文件系统，根目录见 fsRoot），它们的工具和内置工具放在一起。
 * 每轮开始前检查上下文大小，超过阈值先折叠（见 compact.ts）；每轮结束后从这一轮里抽取记忆（见 memory.ts）。
 *
 *   npm run chat                    新会话
 *   npm run chat -- --continue      接着最近一个会话
 *   npm run chat -- --session <id>  接着指定会话
 *
 *   /new        开新会话
 *   /sessions   最近的会话
 *   /compact    马上折叠一次
 *   /memory     看记忆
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
const tools = [
  ...BUILTIN_TOOLS,
  ...memoryTools({
    memory, userTexts: () => [...userTextsOf(session.view().messages), currentLine], sessionId: () => session.id,
    onChange: (e) => memEvents.push(e),
  }),
  ...mcp.tools,
];
const system = stableSystem({ fsRoot: root });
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
rl.setPrompt(`\n${c.cyan(c.bold("›"))} `);
// 逐行读：交互输入和管道输入（一次给好几行）都能用；跑一轮的时候后面的行先排着
const ask = () => rl.prompt();

const home = process.env.HOME ?? "";
const tilde = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);
const memToolCount = tools.filter((t) => t.source === "memory").length;
say();
header("komo", [
  ["模型", brain.model.id],
  ["会话", describe(session)],
  ["工具", `${tools.length} 个 · 内置 ${BUILTIN_TOOLS.length} · 记忆 ${memToolCount}${mcp.connections.map((m) => ` · ${m.name === "fs" ? "文件" : m.name} ${m.tools.length}`).join("")}`],
  ["文件", tilde(root)],
  ["记忆", `${memory.facts.length} 条 · ${extractOn ? "每轮结束后自动整理" : "自动整理已关闭"}`],
  ["追踪", traced ? link(ui!, ui) : "未连接"],
  ["命令", c.gray("/new 新会话  /sessions 会话列表  /compact 折叠  /memory 记忆  /exit 退出")],
]).forEach((l) => say(l));
for (const e of mcp.errors) say(c.red(`    MCP 没连上 ${e}`));
ask();
for await (const raw of rl) {
  const line = raw.trim();
  if (!tty) say(line);
  if (!line) { ask(); continue; }
  if (line === "/exit") break;
  if (line === "/new") { session = store.create(brain.model.id); autoCompactOff = false; injector.reset(); say(c.gray(`  新会话 ${session.id}`)); ask(); continue; }
  if (line === "/memory") {
    memory.load();
    if (!memory.facts.length) say(c.gray("  （还没有记忆）"));
    for (const f of memory.facts) say(`  ${c.cyan(f.id)} ${f.text} ${c.gray(`← "${f.quote}" · ${f.date}`)}`);
    say(c.gray(`  ${memory.file}`));
    ask(); continue;
  }
  if (line === "/sessions") {
    for (const s of store.list().slice(0, 8)) say(`  ${s.id === session.id ? c.cyan("●") : c.gray("○")} ${s.id}  ${c.gray(s.mtime.toLocaleString("zh-CN"))}`);
    ask(); continue;
  }
  if (line === "/compact") { say(); await runCompact(true); say(c.gray(`  会话 ${describe(session)}`)); ask(); continue; }

  say();
  if (!autoCompactOff) await runCompact(false);
  const history = session.view().messages;
  currentLine = line;
  memEvents.length = 0;
  const spin = new Spinner();
  const text = new Indenter(out);
  let textOpen = false, afterTool = false;
  const args = new Map<string, unknown>(); // tool_end 不带参数，从 tool_start 记下来
  const t0 = Date.now();
  spin.start();
  const r = await runTurn({
    brain, system, history, user: line, context: turnContext({ now: new Date(), memory: injector.next() }), tools, sessionId: `cli:${session.id}`,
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
      say(`  ${e.ok ? c.green("⏺") : c.red("⏺")} ${toolCallLine(e.name, args.get(e.id), root)}`);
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
  ask();
}
rl.close();
await mcp.close();
await shutdownTracing();
