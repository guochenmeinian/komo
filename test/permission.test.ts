/** v4：权限模式和沙盒。模型用 faux；沙盒测试只在 macOS 上跑，根目录是 test/.tmp-*（跑完删掉）。 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, Type } from "@earendil-works/pi-ai";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { runTurn } from "../src/harness/loop.js";
import { connectMcp } from "../src/mcp/connection.js";
import type { Brain } from "../src/harness/model.js";
import { needsApproval, parseAnswer, Permissions, riskFromAnnotations, type Answer, type ApprovalRequest } from "../src/tools/permission.js";
import { runSandboxed, sandboxAvailable, sandboxProfile } from "../src/tools/shell.js";
import { defineTool } from "../src/tools/tool.js";
import { initTracing, shutdownTracing } from "../src/shared/trace.js";

const TMP = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), ".tmp-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

function fakeBrain() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const brain: Brain = { models, model: faux.getModel() };
  return { brain, faux };
}

test("三档模式：ask 只放行只读，auto 再放行 write，full 全放行", () => {
  const table = (["ask", "auto", "full"] as const).map((m) => (["read", "write", "destructive"] as const).map((r) => needsApproval(m, r)));
  assert.deepEqual(table, [[false, true, true], [false, false, true], [false, false, false]]);
  assert.deepEqual(["y", "A", "是", "", "nope"].map(parseAnswer), ["y", "a", "y", "n", "n"]);
});

test("MCP annotations 决定风险：readOnlyHint → read，destructiveHint=false → write，没写 → destructive", async () => {
  assert.deepEqual([riskFromAnnotations({ readOnlyHint: true }), riskFromAnnotations({ destructiveHint: false }), riskFromAnnotations({}), riskFromAnnotations()],
    ["read", "write", "destructive", "destructive"]);
  const server = new Server({ name: "fake", version: "1" }, { capabilities: { tools: {} } });
  const schema = { type: "object" as const, properties: {} };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
    { name: "look", inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: "mkdir", inputSchema: schema, annotations: { readOnlyHint: false, destructiveHint: false } },
    { name: "overwrite", inputSchema: schema, annotations: { readOnlyHint: false, destructiveHint: true } },
    { name: "mystery", inputSchema: schema },
  ] }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const conn = await connectMcp("fake", a);
  assert.deepEqual(conn.tools.map((t) => [t.name, t.risk]), [["fake__look", "read"], ["fake__mkdir", "write"], ["fake__overwrite", "destructive"], ["fake__mystery", "destructive"]]);
  await conn.close();
});

test("循环里的权限：拒绝的不执行、作为错误交回模型；回答 a 之后同一工具不再问；tool 观测记下 permission 和 risk", async () => {
  const exporter = new InMemorySpanExporter();
  initTracing({}, new SimpleSpanProcessor(exporter));
  try {
    const ran: string[] = [];
    const read = defineTool({ name: "peek", description: "", parameters: Type.Object({}), run: () => { ran.push("peek"); return "ok"; } });
    const wipe = defineTool({ name: "wipe", description: "", parameters: Type.Object({ path: Type.String() }), run: ({ path }) => { ran.push(`wipe ${path}`); return "wiped"; } });
    const tools = [{ ...read, risk: "read" as const }, { ...wipe, risk: "destructive" as const }];
    const asked: ApprovalRequest[] = [];
    const answers: Answer[] = ["n", "a"];
    const perms = new Permissions("auto", async (req) => { asked.push(req); return answers.shift()!; });
    const { brain, faux } = fakeBrain();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("peek", {}, { id: "1" }), fauxToolCall("wipe", { path: "a" }, { id: "2" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("wipe", { path: "b" }, { id: "3" }), fauxToolCall("wipe", { path: "c" }, { id: "4" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("好了。"),
    ]);
    const r = await runTurn({ brain, system: "s", history: [], user: "x", tools, permit: (t, a) => perms.check(t, a) });
    assert.deepEqual(ran, ["peek", "wipe b", "wipe c"]);
    assert.deepEqual(asked.map((q) => [q.tool, q.args, q.risk, q.mode]), [["wipe", { path: "a" }, "destructive", "auto"], ["wipe", { path: "b" }, "destructive", "auto"]]);
    const results = r.messages.filter((m) => m.role === "toolResult");
    assert.deepEqual(results.map((m) => m.isError), [false, true, false, false]);
    assert.match(results[1].role === "toolResult" && results[1].content[0].type === "text" ? results[1].content[0].text : "", /user denied/);
    const verdicts = exporter.getFinishedSpans().filter((s) => s.name.startsWith("tool ")).sort((x, y) => x.startTime[0] - y.startTime[0] || x.startTime[1] - y.startTime[1])
      .map((s) => [s.attributes["langfuse.observation.metadata.permission"], s.attributes["langfuse.observation.metadata.risk"]]);
    assert.deepEqual(verdicts, [["not-needed", "read"], ["denied", "destructive"], ["always", "destructive"], ["always", "destructive"]]);
  } finally {
    await shutdownTracing();
  }
});

test("沙盒规则：写只放行工作目录和临时目录；凭据目录读写都挡，而且排在后面覆盖前面的放行", () => {
  const p = sandboxProfile("/Users/me/proj", ["/Users/me/.ssh", "/Users/me/komo-data"], "/var/folders/x/T");
  assert.ok(p.includes("(deny network*)"));
  assert.ok(p.includes('(allow file-write* (subpath "/Users/me/proj") (subpath "/var/folders/x/T") (subpath "/private/var/folders/x/T")'));
  assert.ok(!p.includes('(deny file-read* (subpath "/Users/me"))'));
  const lines = p.split("\n");
  const allow = lines.findIndex((l) => l.startsWith("(allow file-write*"));
  assert.ok(lines.indexOf('(deny file-read* (subpath "/Users/me/.ssh") (subpath "/Users/me/komo-data"))') > allow);
  assert.ok(lines.indexOf('(deny file-write* (subpath "/Users/me/.ssh") (subpath "/Users/me/komo-data"))') > allow);
});

test("沙盒里真的跑：工作目录能写，外面写不了，凭据目录读不了，超时会杀掉", { skip: !sandboxAvailable() && "需要 macOS sandbox-exec" }, async () => {
  const root = join(TMP, "box");
  const outside = join(TMP, "outside.txt");
  writeFileSync(join(TMP, "secret.txt"), "s3cret");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(root);
  const blocked = [join(TMP, "secret.txt")];
  const w = await runSandboxed("echo hi > in.txt && cat in.txt", root, blocked);
  assert.deepEqual([w.code, w.output.trim()], [0, "hi"]);
  const e = await runSandboxed(`echo x > ${JSON.stringify(outside)}`, root, blocked);
  assert.ok(e.code !== 0 && /Operation not permitted/.test(e.output) && !existsSync(outside), e.output);
  const rd = await runSandboxed(`cat ${JSON.stringify(join(TMP, "secret.txt"))}`, root, blocked);
  assert.ok(rd.code !== 0 && !rd.output.includes("s3cret"), rd.output);
  const ok = await runSandboxed(`cat ${JSON.stringify(join(root, "in.txt"))} /etc/hosts >/dev/null && echo readable`, root, blocked);
  assert.equal(ok.output.trim(), "readable");
  assert.ok(root.startsWith(homedir()));
  const t = await runSandboxed("sleep 5", root, blocked, 300);
  assert.equal(t.timedOut, true);
});
