/**
 * 命令行对话：读一行、跑一轮、流式打印。每个会话存成 data/sessions/<id>.jsonl，Langfuse session 是 cli:<id>。
 * 启动时连 MCP 服务（现在只有文件系统，根目录见 fsRoot），它们的工具和内置工具放在一起。
 * 每轮开始前检查上下文大小，超过阈值先折叠（见 compact.ts）。
 *
 *   npm run chat                    新会话
 *   npm run chat -- --continue      接着最近一个会话
 *   npm run chat -- --session <id>  接着指定会话
 *
 *   /new        开新会话
 *   /sessions   最近的会话
 *   /compact    马上折叠一次
 *   /exit       退出
 */
import { createInterface } from "node:readline";
import { compact, compactionSettings, contextTokens, type CompactResult } from "./compact.js";
import { stableSystem, turnContext } from "./context.js";
import { runTurn } from "./loop.js";
import { filesystemServer, fsRoot, loadMcp } from "./mcp.js";
import { brainFromEnv } from "./model.js";
import { SessionStore, type Session } from "./session.js";
import { BUILTIN_TOOLS } from "./tools.js";
import { initTracing, shutdownTracing } from "./trace.js";

const argv = process.argv.slice(2);
const brain = brainFromEnv();
const root = fsRoot();
const mcp = await loadMcp([filesystemServer(root)]);
const tools = [...BUILTIN_TOOLS, ...mcp.tools];
const system = stableSystem({ fsRoot: root });
const settings = compactionSettings(brain);
const store = new SessionStore();

const traced = initTracing();
const ui = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;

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
  return `session ${s.id} · ${s.messageCount} 条消息${v.compaction ? `（已折叠，保留 ${v.kept.length} 条原文）` : ""} · 上下文约 ${contextTokens(v)} token`;
};

function printCompact(r: CompactResult) {
  if (r.status === "done") console.log(`  [折叠] ${r.summarized} 条消息 → 摘要，保留 ${r.kept} 条原文 · ${r.tokensBefore} → 约 ${r.tokensAfter} token · trace ${r.traceId}`);
  else console.log(`  [没折叠] ${r.reason}（约 ${r.tokensBefore} token）`);
}

async function runCompact(force: boolean) {
  try {
    const r = await compact({ brain, session, settings, sessionId: `cli:${session.id}`, force });
    if (r.status === "skipped" && r.reason === "summary not smaller") autoCompactOff = true;
    if (force || r.status === "done" || r.reason !== "under threshold") printCompact(r);
  } catch (e) {
    console.log(`  [折叠失败] ${e instanceof Error ? e.message : String(e)}`);
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
// 逐行读：交互输入和管道输入（一次给好几行）都能用；跑一轮的时候后面的行先排着
const ask = () => process.stdout.write("\n你 › ");
console.log(`komo · ${brain.model.id}${traced ? ` · Langfuse ${ui}` : " · 未接 Langfuse"}`);
console.log(`工具 ${tools.length} 个：内置 ${BUILTIN_TOOLS.length}，MCP ${mcp.tools.length}（${mcp.connections.map((c) => `${c.name} ${c.tools.length}`).join("、") || "无"}）· 文件根目录 ${root}`);
console.log(`${describe(session)} · 折叠阈值 ${settings.triggerTokens}，保留 ${settings.keepTokens}`);
for (const e of mcp.errors) console.log(`  MCP 没连上 ${e}`);
ask();
for await (const raw of rl) {
  const line = raw.trim();
  if (!process.stdin.isTTY) process.stdout.write(`${line}\n`);
  if (!line) { ask(); continue; }
  if (line === "/exit") break;
  if (line === "/new") { session = store.create(brain.model.id); autoCompactOff = false; console.log(`新会话 ${session.id}`); ask(); continue; }
  if (line === "/sessions") {
    for (const s of store.list().slice(0, 8)) console.log(`  ${s.id}  ${s.mtime.toLocaleString("zh-CN")}${s.id === session.id ? "  ← 当前" : ""}`);
    ask(); continue;
  }
  if (line === "/compact") { await runCompact(true); console.log(`  ${describe(session)}`); ask(); continue; }

  if (!autoCompactOff) await runCompact(false);
  const history = session.view().messages;
  process.stdout.write("komo › ");
  const r = await runTurn({
    brain, system, history, user: line, context: turnContext(new Date()), tools, sessionId: `cli:${session.id}`,
    onEvent: (e) => {
      if (e.type === "text") process.stdout.write(e.delta);
      if (e.type === "tool_start") process.stdout.write(`\n  · ${e.name}(${JSON.stringify(e.args)})`);
      if (e.type === "tool_end") process.stdout.write(` → ${e.ok ? "" : "✗ "}${e.output.slice(0, 120)}\n        `);
    },
  });
  session.appendMessages(r.messages.slice(history.length));
  if (r.error) console.log(`\n[${r.stop}] ${r.error}`);
  console.log(`\n  (${r.steps} 步 · 输入 ${r.usage.input} / 缓存 ${r.usage.cacheRead} / 输出 ${r.usage.output} token · 上下文约 ${contextTokens(session.view())} · trace ${r.traceId})`);
  ask();
}
rl.close();
await mcp.close();
await shutdownTracing();
