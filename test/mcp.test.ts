/** v1：MCP 工具。服务是进程内的假服务（InMemoryTransport），不走网络、不起子进程。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { runTurn } from "../src/loop.js";
import { connectMcp, fsRoot, toolName } from "../src/mcp.js";
import type { Brain } from "../src/model.js";
import { initTracing, shutdownTracing } from "../src/trace.js";

const ECHO_SCHEMA = { type: "object", properties: { text: { type: "string" }, times: { type: "number" } }, required: ["text"] };

/** 假服务：echo 把 text 重复 times 次，分两段文本返回；fail 总是返回 isError */
async function fakeServer() {
  const server = new Server({ name: "fake", version: "1.0.0" }, { capabilities: { tools: {} } });
  const calls: unknown[] = [];
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: "echo", description: "Echo text back.", inputSchema: ECHO_SCHEMA },
      { name: "fail", description: "Always fails.", inputSchema: { type: "object", properties: {} } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    calls.push(req.params);
    const a = (req.params.arguments ?? {}) as { text?: string; times?: number };
    if (req.params.name === "echo") {
      return { content: [{ type: "text", text: (a.text ?? "").repeat(a.times ?? 1) }, { type: "text", text: "(done)" }] };
    }
    return { content: [{ type: "text", text: "disk on fire" }], isError: true };
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const conn = await connectMcp("fake", clientSide);
  return { conn, calls };
}

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

test("MCP 工具变成 ToolDef：名字带服务前缀，参数就是服务给的 JSON Schema", async () => {
  const { conn } = await fakeServer();
  assert.deepEqual(conn.tools.map((t) => [t.name, t.description, t.source]), [
    ["fake__echo", "Echo text back.", "mcp:fake"],
    ["fake__fail", "Always fails.", "mcp:fake"],
  ]);
  assert.deepEqual(conn.tools[0].parameters, ECHO_SCHEMA);
  await conn.close();
});

test("工具名里不合规则的字符换成 _，最长 64", () => {
  assert.equal(toolName("my.server", "read file"), "my_server__read_file");
  assert.equal(toolName("s", "x".repeat(100)).length, 64);
});

test("循环里调 MCP 工具：参数先校验（字符串转数字），文本内容拼起来交回模型；tool 观测带 source", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const { conn, calls } = await fakeServer();
    const { brain, faux } = fakeBrain();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("fake__echo", { text: "ab", times: "2" }, { id: "e" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("好了。"),
    ]);
    const r = await runTurn({ brain, system: "s", history: [], user: "echo", tools: conn.tools });
    const result = r.messages.find((m) => m.role === "toolResult")!;
    assert.equal(result.role === "toolResult" && result.content[0].type === "text" && result.content[0].text, "abab\n(done)");
    assert.deepEqual(calls, [{ name: "echo", arguments: { text: "ab", times: 2 } }]);
    const tool = exporter.getFinishedSpans().find((s) => s.name === "tool fake__echo")!;
    assert.equal(tool.attributes["langfuse.observation.metadata.source"], "mcp:fake");
    await conn.close();
  } finally {
    await shutdownTracing();
  }
});

test("服务返回 isError：作为错误结果交回模型，不中断", async () => {
  const { conn } = await fakeServer();
  const { brain, faux } = fakeBrain();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("fake__fail", {}, { id: "f" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("出错了。"),
  ]);
  const r = await runTurn({ brain, system: "s", history: [], user: "x", tools: conn.tools });
  const result = r.messages.find((m) => m.role === "toolResult")!;
  assert.equal(result.role === "toolResult" && result.isError, true);
  assert.equal(result.role === "toolResult" && result.content[0].type === "text" && result.content[0].text, "Error: disk on fire");
  assert.equal(r.reply, "出错了。");
  await conn.close();
});

test("文件系统根目录：默认是仓库里的 sandbox；家目录和它的上级拒绝", () => {
  assert.match(fsRoot({}), /[\\/]komo[\\/]sandbox$/);
  const home = homedir();
  assert.throws(() => fsRoot({ KOMO_FS_ROOT: home }), /家目录/);
  assert.throws(() => fsRoot({ KOMO_FS_ROOT: "/" }), /家目录/);
  assert.throws(() => fsRoot({ KOMO_FS_ROOT: join(home, "..") }), /家目录/);
});
