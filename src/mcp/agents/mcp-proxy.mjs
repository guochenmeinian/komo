// Codex 和 Claude Code 把这个文件当 stdio MCP 服务启动：JSON-RPC 2.0 按行读写，tools/list 和 tools/call 转给 komo 的 agents 服务。
// 环境变量 KOMO_AGENTS_URL、KOMO_AGENTS_TOKEN 由 komo 给；在 Electron 里靠 ELECTRON_RUN_AS_NODE=1 当 Node 跑。
import { createInterface } from "node:readline";

const url = process.env.KOMO_AGENTS_URL;
const token = process.env.KOMO_AGENTS_TOKEN;
const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

async function post(path, body) {
  const response = await fetch(url + path, {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `komo agents ${response.status}`);
  return data;
}

async function handle(message) {
  switch (message.method) {
    case "initialize": {
      const asked = message.params?.protocolVersion;
      return { protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "komo", version: "0.0.1" } };
    }
    case "ping": return {};
    case "tools/list": return post("/agents/tools/list", {});
    case "tools/call": return post("/agents/tools/call", { name: message.params?.name, arguments: message.params?.arguments ?? {} });
    default: throw Object.assign(new Error(`method not found: ${message.method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  handle(message).then(
    (result) => send({ jsonrpc: "2.0", id: message.id, result }),
    (error) => send({ jsonrpc: "2.0", id: message.id, error: { code: error.code ?? -32603, message: error.message } }),
  );
}).on("close", () => process.exit(0));
