/** v1：MCP 工具。服务是进程内的假服务（InMemoryTransport），不走网络、不起子进程。 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { runTurn } from "../src/harness/loop.js";
import { fsRoot } from "../src/mcp/client.js";
import { connectMcp, toolName } from "../src/mcp/connection.js";
import { configuredMcpServers, serverFromConfig } from "../src/mcp/config.js";
import { DesktopSettings } from "../src/surfaces/desktop/settings.js";
import { McpManager } from "../src/surfaces/desktop/mcp-manager.js";
import type { Brain } from "../src/harness/model.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";

const ECHO_SCHEMA = { type: "object", properties: { text: { type: "string" }, times: { type: "number" } }, required: ["text"] };

/** 假服务：echo 把 text 重复 times 次，分两段文本返回；fail 总是返回 isError */
async function fakeServer(allowTools?: readonly string[]) {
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
  const conn = await connectMcp("fake", clientSide, allowTools);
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

test("MCP 工具白名单按服务的原名过滤，漏配的工具给出错误", async () => {
  const { conn } = await fakeServer(["echo"]);
  try {
    assert.deepEqual(conn.tools.map((tool) => tool.name), ["fake__echo"]);
  } finally {
    await conn.close();
  }
  await assert.rejects(fakeServer(["nonexistent"]), /服务未找到已配置的工具：nonexistent/);
});

test("MCP 配置只注入声明的变量，个别缺凭据或禁用的服务不影响其他连接", () => {
  const dir = mkdtempSync(join(tmpdir(), "komo-mcp-config-"));
  try {
    const path = join(dir, "mcp.json");
    writeFileSync(path, JSON.stringify({ mcpServers: {
      feishu: { command: "some-mcp", args: ["mcp"], env: { APP_SECRET: "${FEISHU_APP_SECRET}" }, allowTools: ["docx.v1.document.rawContent"] },
      disabled: { enabled: false },
      missing: { command: "some-mcp", env: { KEY: "${MISSING_KEY}" } },
    } }));
    const result = configuredMcpServers({ KOMO_MCP_CONFIG: path, FEISHU_APP_SECRET: "fixture", LLM_API_KEY: "unrelated" });
    assert.deepEqual(result.servers.map((server) => ({
      name: server.name, tools: server.allowTools, env: Object.fromEntries(Object.entries("env" in server ? server.env ?? {} : {})),
    })), [{ name: "feishu", tools: ["docx.v1.document.rawContent"], env: { APP_SECRET: "fixture" } }]);
    assert.deepEqual(result.errors, ["missing: 缺少环境变量 MISSING_KEY"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test("网址服务：http 和 sse 都认，headers 里的 ${VAR} 会替换；地址不完整就拒绝", () => {
  const env = { NOTION_TOKEN: "secret" };
  const notion = serverFromConfig("notion", { url: "https://mcp.notion.com/mcp", headers: { Authorization: "Bearer ${NOTION_TOKEN}" } }, env) as { url: string; type: string; headers: Record<string, string> };
  assert.deepEqual([notion.url, notion.type, { ...notion.headers }], ["https://mcp.notion.com/mcp", "http", { Authorization: "Bearer secret" }]);
  assert.equal((serverFromConfig("old", { type: "sse", url: "https://x.example/sse" }, env) as { type: string }).type, "sse");
  assert.throws(() => serverFromConfig("bad", { url: "mcp.example.com" }, env), /http:\/\/ 或 https:\/\//);
});

test("设置里的 MCP：界面只拿到密钥名字，改的时候留空沿用已存的值", async () => {
  const dir = mkdtempSync(join(tmpdir(), "komo-mcp-settings-"));
  try {
    const file = join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ mcpServers: { github: { command: "definitely-not-a-command", args: ["x"], env: { GITHUB_TOKEN: "ghp_saved" }, enabled: false } } }));
    const settings = new DesktopSettings(file);
    const manager = new McpManager(settings, () => {});
    const view = manager.list().find((server) => server.name === "github")!;
    assert.deepEqual(view.envKeys, ["GITHUB_TOKEN"]);
    assert.ok(!JSON.stringify(manager.list()).includes("ghp_saved"));
    await manager.save("github", { transport: "stdio", command: "still-not-a-command", args: ["y"], env: { GITHUB_TOKEN: "" } }, "github");
    assert.equal(settings.mcpServers.github.env?.GITHUB_TOKEN, "ghp_saved");
    assert.equal(settings.mcpServers.github.command, "still-not-a-command");
    await assert.rejects(manager.save("github", { transport: "stdio", command: "x", env: { NEW_KEY: "" } }, "github"), /NEW_KEY/);
    await manager.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GitHub 预设连接失败时向登录界面报告失败，保留可重试状态", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "komo-github-"));
  t.mock.method(globalThis, "fetch", async () => new Response("service unavailable", { status: 503 }));
  const manager = new McpManager(new DesktopSettings(join(dir, "settings.json")), () => {});
  try {
    await assert.rejects(manager.addPreset("github", { token: "fake-test-token" }), /连不上/);
    const entry = manager.list().find((server) => server.name === "github")!;
    assert.equal(entry.status, "failed");
    assert.equal(entry.enabled, false);
    assert.ok(!JSON.stringify(entry).includes("fake-test-token"));
  } finally {
    await manager.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
