/**
 * 网页入口：npm run web，打开 http://localhost:3300（KOMO_PORT 可改）。
 * 默认接着最近一个会话，所以命令行里聊过的在网页里能接着聊；Langfuse session 是 web:<id>。
 */
import { appFromEnv } from "../runtime/from-env.js";
import { Conversations } from "./conversations.js";
import { komoServer } from "./server.js";
import { initTracing, shutdownTracing } from "../shared/trace.js";

const { app, mcp } = await appFromEnv("web", {
  mode: process.env.KOMO_MODE,
  session: (store) => (process.argv.includes("--new") ? undefined : store.latest() ?? undefined),
});
const traced = initTracing();
const ui = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
const port = Number(process.env.KOMO_PORT) || 3300;
const conversations = new Conversations(app);
const server = komoServer(app, { traceBase: traced && ui ? `${ui}/project/${process.env.LANGFUSE_PROJECT_ID || "komo"}/traces/` : undefined }, conversations);

server.listen(port, "127.0.0.1", () => {
  console.log(`\n  ◆ komo 网页  http://localhost:${port}`);
  console.log(`    会话 ${app.session.id} · 模式 ${app.perms.mode} · 工具 ${app.tools.length} 个${mcp.errors.length ? ` · MCP 没连上 ${mcp.errors.join("; ")}` : ""}`);
  console.log(`    追踪 ${traced ? ui : "未连接"} · Ctrl-C 退出\n`);
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  app.shutdown();
  server.closeAllConnections();
  server.close();
  await mcp.close();
  await shutdownTracing();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// 网页的收件箱不会关，一直跑；多条排队的消息合成一轮
await conversations.run();
