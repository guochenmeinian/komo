import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { assertPublicUrl, htmlToText, searchProvider, webTools } from "../src/tools/web.js";
import { validateWorkspace } from "../src/runtime/workspace.js";
import { ownWorkspaces, workspaceTools } from "../src/tools/workspace.js";

const scratch = mkdtempSync(join(tmpdir(), "komo-ws-"));
after(() => rmSync(scratch, { force: true, recursive: true }));

function setup() {
  const cwd = mkdtempSync(join(scratch, "proj-"));
  const dataDir = mkdtempSync(join(scratch, "data-"));
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "app.ts"), "export function steer() {\n  return 'steered';\n}\n");
  writeFileSync(join(cwd, "src", "loop.ts"), "import { steer } from './app';\nsteer();\n");
  writeFileSync(join(cwd, "README.md"), "# demo\n");
  writeFileSync(join(dataDir, "memory.md"), "secret fact\n");
  const tools = Object.fromEntries(workspaceTools({ cwd, dataDir }).map((t) => [t.name, t]));
  const run = (name: string, args: Record<string, unknown>) => Promise.resolve().then(() => tools[name].run(args, { now: () => new Date() }));
  return { cwd, dataDir, tools, run };
}

test("grep 和 find 用 ripgrep：按内容、按文件名，路径相对工作目录", async () => {
  const { run } = setup();
  assert.deepEqual((await run("grep", { pattern: "steer\\(" })).split("\n").sort(), ["src/app.ts", "src/loop.ts"]);
  assert.match(await run("grep", { pattern: "return", output_mode: "content" }), /^src\/app\.ts:2:  return 'steered';$/m);
  assert.equal(await run("grep", { pattern: "nothing-here" }), "No matches.");
  assert.deepEqual((await run("find", { pattern: "**/*.ts" })).split("\n").sort(), ["src/app.ts", "src/loop.ts"]);
});

test("read 带行号、可分段；edit 只改唯一匹配；write 建目录", async () => {
  const { cwd, run } = setup();
  assert.equal(await run("read", { path: "src/app.ts", offset: 2, limit: 1 }), "     2\t  return 'steered';\n… 2 more lines; read on with offset 3");
  await assert.rejects(() => run("edit", { path: "src/loop.ts", old_text: "steer", new_text: "x" }), /occurs 2 times/);
  assert.equal(await run("edit", { path: "src/app.ts", old_text: "'steered'", new_text: "'done'" }), "Edited src/app.ts (1 replacement)");
  assert.match(readFileSync(join(cwd, "src", "app.ts"), "utf8"), /'done'/);
  assert.match(await run("write", { path: "notes/plan.md", content: "a\nb" }), /^Created notes\/plan\.md/);
  assert.match(await run("ls", {}), /^notes\/\nsrc\/\nREADME\.md {2}7B$/);
});

test("数据目录和凭据目录读不到，软链接也绕不过去；会话自己的目录能用", async () => {
  const { cwd, dataDir, run } = setup();
  await assert.rejects(() => run("read", { path: join(dataDir, "memory.md") }), /private to the app/);
  await assert.rejects(() => run("read", { path: "~/.ssh/id_ed25519" }), /private to the app/);
  symlinkSync(dataDir, join(cwd, "sneaky"));
  await assert.rejects(() => run("read", { path: "sneaky/memory.md" }), /private to the app/);
  const own = join(ownWorkspaces(dataDir), "s1");
  mkdirSync(own, { recursive: true });
  const ownTools = Object.fromEntries(workspaceTools({ cwd: own, dataDir }).map((t) => [t.name, t]));
  assert.match(String(await ownTools.write.run({ path: "a.txt", content: "hi" }, { now: () => new Date() })), /^Created a\.txt/);
});

test("写工作目录里算 write，写外面算 destructive（任何模式都先问）", () => {
  const { tools } = setup();
  const risk = tools.write.risk as (args: { path: string }) => string;
  assert.equal(risk({ path: "src/new.ts" }), "write");
  assert.equal(risk({ path: join(homedir(), "elsewhere.txt") }), "destructive");
});

test("工作目录要是存在的绝对路径，不能是 komo 的数据目录", () => {
  const { cwd, dataDir } = setup();
  assert.equal(validateWorkspace(cwd, dataDir), cwd);
  assert.throws(() => validateWorkspace("relative/path", dataDir), /绝对路径/);
  assert.throws(() => validateWorkspace(join(cwd, "missing"), dataDir), /不存在/);
  assert.throws(() => validateWorkspace(join(cwd, "README.md"), dataDir), /不是文件夹/);
  assert.throws(() => validateWorkspace(dataDir, dataDir), /数据目录/);
});

test("web_fetch 只读公开网址：本机、内网、带账号的网址都拒绝", async () => {
  for (const url of ["http://127.0.0.1:3200/", "http://localhost/", "http://10.0.0.8/", "http://192.168.1.1/", "http://[::1]/", "file:///etc/passwd", "https://u:p@example.com/"]) {
    await assert.rejects(() => assertPublicUrl(url), /local or private|only http|credentials/, url);
  }
});

test("HTML 转纯文本：去掉脚本和导航，保留标题、列表和链接网址", () => {
  const text = htmlToText(`<html><head><title>发布说明</title><script>alert(1)</script></head><body><nav>菜单</nav>
    <h1>v2.0</h1><ul><li>支持插话</li><li>见 <a href="https://example.com/steer">文档</a></li></ul></body></html>`);
  assert.equal(text, "发布说明\n\n# v2.0\n\n- 支持插话\n- 见 文档 (https://example.com/steer)");
});

test("搜索服务按环境变量选：指定的优先，否则按 Tavily、Brave、Exa 的顺序", () => {
  assert.equal(searchProvider({}), undefined);
  assert.deepEqual(searchProvider({ BRAVE_API_KEY: "b", EXA_API_KEY: "e" }), { provider: "brave", key: "b" });
  assert.deepEqual(searchProvider({ KOMO_SEARCH_PROVIDER: "exa", BRAVE_API_KEY: "b", EXA_API_KEY: "e" }), { provider: "exa", key: "e" });
});

test("Pi 只在明确选择 exa-mcp 时免密钥搜索，返回来源并传递远端错误", async (t) => {
  assert.deepEqual(webTools({}).map((tool) => tool.name), ["web_fetch"]);
  const tools = webTools({ KOMO_SEARCH_PROVIDER: "exa-mcp", BRAVE_API_KEY: "unused" });
  const search = tools.find((tool) => tool.name === "web_search")!;
  const query = "Node.js release schedule";
  let fail = false;
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    assert.equal(String(input), "https://mcp.exa.ai/mcp?tools=web_search_exa");
    assert.equal(new Headers(init.headers).has("authorization"), false);
    if (init.method === "GET") return new Response(null, { status: 405 });
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "exa", version: "1" } });
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    assert.equal(method, "tools/call");
    assert.deepEqual(params, { name: "web_search_exa", arguments: { query, numResults: 2 } });
    return reply({ isError: fail, content: [{ type: "text", text: fail ? "rate limited" : "URL: https://nodejs.org/en/about/previous-releases" }] });
  });
  const run = async () => search.run({ query, count: 2 }, { now: () => new Date() });
  assert.match(await run(), /nodejs\.org/);
  fail = true;
  await assert.rejects(run, /rate limited/);
});
