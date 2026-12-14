/**
 * 命令行对话：读一行、跑一轮、流式打印，历史接着用。一次启动是一个 Langfuse session。
 *   /new   清空历史，换一个 session
 *   /exit  退出
 */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import type { Message } from "@earendil-works/pi-ai";
import { runTurn } from "./loop.js";
import { brainFromEnv } from "./model.js";
import { BUILTIN_TOOLS } from "./tools.js";
import { initTracing, shutdownTracing } from "./trace.js";

const SYSTEM = `You are komo, a personal assistant. Reply in the user's language, briefly.
Use tools when they help: get_time for the current date or time, calculate for any arithmetic. Never guess a time or do math in your head.`;

const brain = brainFromEnv();
const traced = initTracing();
const ui = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
let session = randomUUID().slice(0, 8);
let history: Message[] = [];
const rl = createInterface({ input: process.stdin, terminal: false });

// 逐行读：交互输入和管道输入（一次给好几行）都能用；跑一轮的时候后面的行先排着
const ask = () => process.stdout.write("\n你 › ");
console.log(`komo · ${brain.model.id} · session ${session}${traced ? ` · Langfuse ${ui}` : " · 未接 Langfuse"}`);
ask();
for await (const raw of rl) {
  const line = raw.trim();
  if (!process.stdin.isTTY) process.stdout.write(`${line}\n`);
  if (!line) { ask(); continue; }
  if (line === "/exit") break;
  if (line === "/new") { session = randomUUID().slice(0, 8); history = []; console.log(`新会话 ${session}`); ask(); continue; }
  process.stdout.write("komo › ");
  const r = await runTurn({
    brain, system: SYSTEM, history, user: line, tools: BUILTIN_TOOLS, sessionId: `cli:${session}`,
    onEvent: (e) => {
      if (e.type === "text") process.stdout.write(e.delta);
      if (e.type === "tool_start") process.stdout.write(`\n  · ${e.name}(${JSON.stringify(e.args)})`);
      if (e.type === "tool_end") process.stdout.write(` → ${e.ok ? "" : "✗ "}${e.output.slice(0, 120)}\n        `);
    },
  });
  history = r.messages;
  if (r.error) console.log(`\n[${r.stop}] ${r.error}`);
  console.log(`\n  (${r.steps} 步 · 输入 ${r.usage.input} / 缓存 ${r.usage.cacheRead} / 输出 ${r.usage.output} token · trace ${r.traceId})`);
  ask();
}
rl.close();
await shutdownTracing();
