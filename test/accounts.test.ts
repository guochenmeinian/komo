import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brainForEndpoint } from "../src/engines/api-providers.js";
import { App } from "../src/runtime/app.js";
import { createDesktopRuntime } from "../src/surfaces/desktop/runtime.js";
import { driverOf } from "../src/shared/engine-id.js";
import { accountHome, cliEnvironment, codexEndpointArgs, endpointFrom, instanceEnv, readInstances } from "../src/engines/instances.js";
import { claudeCode, readAccount, signInLink, SignIns } from "../src/engines/sign-in.js";
import { streamBrain } from "../src/harness/model.js";
import { mergePath } from "../src/shared/shell-path.js";
import { fakeEngine, replying } from "./fake-engine.js";

const posix = { skip: process.platform === "win32" };
const until = async (ok: () => unknown) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error("等太久了"); };

/** 隔离的 HOME、数据目录和两个假 CLI */
async function sandbox(run: (dir: string, bins: { claude: string; codex: string }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "komo-accounts-"));
  const bins = { claude: join(dir, "claude.mjs"), codex: join(dir, "codex.mjs") };
  for (const path of Object.values(bins)) { copyFileSync(new URL("./fake-cli.mjs", import.meta.url), path); chmodSync(path, 0o700); }
  const set: Record<string, string | undefined> = {
    HOME: dir, SHELL: "/bin/sh", KOMO_DATA_DIR: join(dir, "data"), KOMO_CLAUDE_BIN: bins.claude, KOMO_CODEX_BIN: bins.codex,
    ...Object.fromEntries(["ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "OPENAI_API_KEY", "LLM_BASE_URL", "LLM_API_KEY", "KOMO_MODEL", "LLM_MODEL", "KOMO_ENGINE", "LANGFUSE_HOST"].map((k) => [k, undefined])),
  };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (values: typeof set) => { for (const [k, v] of Object.entries(values)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  apply(set);
  try { await run(dir, bins); } finally { apply(before); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

test("登录链接只认官方页面，授权码和邮件登录码分得开", () => {
  assert.ok(signInLink("claude", "https://claude.com/cai/oauth/authorize?code=true"));
  for (const bad of ["https://claude.com.evil.test/x", "http://claude.ai/x", "https://a@claude.ai/", "nope"]) assert.equal(signInLink("claude", bad), undefined);
  assert.equal(signInLink("codex", "https://claude.ai/x"), undefined);
  assert.equal(claudeCode(" abcDEF123#state "), "abcDEF123#state");
  assert.throws(() => claudeCode("123456"), /邮件里的登录码/);
  assert.throws(() => claudeCode("has space in it"), /不像/);
});

test("另加的账号和接口不继承环境里的 key；接口的 key 不进启动参数", () => {
  process.env.ANTHROPIC_API_KEY = "inherited";
  try {
    const account = instanceEnv("claude-1a2b3c4d", { kind: "account", name: "工作", home: "/x/work" });
    const env = cliEnvironment("claude-1a2b3c4d", account) as Record<string, string>;
    assert.equal(env.CLAUDE_CONFIG_DIR, "/x/work");
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal((cliEnvironment("claude") as Record<string, string>).ANTHROPIC_API_KEY, "inherited");
  } finally { delete process.env.ANTHROPIC_API_KEY; }
  const endpoint = endpointFrom({ baseUrl: "https://api.deepseek.com/anthropic/", apiKey: "sk-1", model: "deepseek-v4-pro", haiku: "deepseek-v4-flash" });
  assert.deepEqual(instanceEnv("claude-1a2b3c4d", { kind: "endpoint", name: "DS", home: "/x/ds", endpoint }), {
    CLAUDE_CONFIG_DIR: "/x/ds", ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic", ANTHROPIC_API_KEY: "sk-1", ANTHROPIC_AUTH_TOKEN: "sk-1",
    ANTHROPIC_MODEL: "deepseek-v4-pro", ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-v4-flash",
  });
  assert.ok(!codexEndpointArgs(endpoint).join(" ").includes("sk-1"));
});

test("存着的 key 只属于原来的地址；两个账号不能共用登录目录；坏掉的一条不影响其他的", () => {
  const saved = endpointFrom({ baseUrl: "https://a.test/v1", apiKey: "k" });
  assert.equal(endpointFrom({ baseUrl: "https://a.test/v2" }, saved).apiKey, "k");
  assert.throws(() => endpointFrom({ baseUrl: "https://b.test/v1" }, saved), /重新填写/);
  assert.throws(() => accountHome("claude", "claude-00000002", { "claude-00000001": { kind: "account", name: "a", home: "/x/a" } }, "/root", "/x/a"), /另一个账号/);
  assert.deepEqual(Object.keys(readInstances({
    "claude-00000001": { kind: "account", name: "好的", home: "/x/a" }, "claude-00000002": { kind: "account", name: "没目录" }, "pi-00000003": { kind: "api", name: "没 key" }, other: {},
  })), ["claude-00000001"]);
  assert.equal(driverOf("codex-00000001"), "codex");
  assert.equal(driverOf("pi-rpc"), null);
  assert.equal(mergePath("/a:/b", "/b:/c"), "/a:/b:/c");
});

test("Claude：贴错码说清原因，贴对了确认登录，退出后再确认", posix, () => sandbox(async (dir, bins) => {
  const done: string[] = [];
  const signIns = new SignIns({ changed: () => {}, signedIn: async (id) => { done.push(id); }, open: () => {} });
  const target = { id: "claude-1a2b3c4d", path: bins.claude, env: { CLAUDE_CONFIG_DIR: join(dir, "work") } };
  assert.equal((await readAccount(target)).login, "signed-out");
  signIns.start(target);
  await until(() => signIns.view(target.id)?.phase === "waiting");
  assert.match(signIns.view(target.id)!.url!, /^https:\/\/claude\.com\//);
  signIns.submitCode(target.id, "wrong-code-123");
  await until(() => signIns.view(target.id)?.phase === "failed");
  assert.match(signIns.view(target.id)!.message!, /没有接受/);
  assert.ok(!JSON.stringify(signIns.view(target.id)).includes("wrong-code"));
  signIns.start(target);
  await until(() => signIns.view(target.id)?.phase === "waiting");
  signIns.submitCode(target.id, "good-code-123#state");
  await until(() => done.length);
  assert.deepEqual(await readAccount(target), { login: "signed-in", email: "work@example.test", plan: "max", method: "subscription" });
  assert.equal((await readAccount({ id: "claude", path: bins.claude })).login, "signed-out", "默认账号不受影响");
  await signIns.signOut(target);
  assert.equal((await readAccount(target)).login, "signed-out");
  signIns.start(target);
  await until(() => signIns.view(target.id)?.phase === "waiting");
  signIns.cancel(target.id);
  assert.equal(signIns.view(target.id), null);
}));

test("桌面：加 ChatGPT 账号、登录、改名、隐藏、退出、移除；重开后还在", posix, () => sandbox(async (dir, bins) => {
  const userData = join(dir, "user");
  const runtime = await createDesktopRuntime(userData);
  const get = (id: string) => runtime.snapshot().engines.find((e) => e.id === id) as Record<string, any> | undefined;
  try {
    await runtime.scanCodingAgents();
    assert.equal(get("codex")!.state, "signed-out");
    const id = await runtime.actions.aiAddAccount("codex", { name: "工作" });
    const opened: string[] = [];
    // 不真的开浏览器：直接用登录控制器走一遍，状态由同一个假 CLI 写进账号目录
    const signIns = new SignIns({ changed: () => {}, signedIn: async () => {}, open: (url) => { opened.push(url); } });
    const home = get(id)!.home as string;
    signIns.start({ id, path: bins.codex, env: { CODEX_HOME: home } }, { device: true });
    await until(() => signIns.view(id)?.phase === "waiting");
    assert.equal(signIns.view(id)!.userCode, "ABCD-12345");
    await until(() => !signIns.view(id));
    assert.deepEqual(opened, ["https://auth.openai.com/codex/device"]);
    await runtime.scanCodingAgents();
    assert.equal(get(id)!.state, "ready");
    assert.equal(get(id)!.plan, "plus");
    assert.equal(get("codex")!.state, "signed-out", "两个账号各管各的");
    await runtime.actions.aiRename(id, "公司");
    runtime.actions.aiHide(id, true);
    assert.deepEqual([get(id)!.label, get(id)!.hidden], ["公司", true]);
    assert.equal(readInstances(JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).instances)[id].name, "公司");
    await runtime.actions.aiSignOut(id);
    assert.equal(get(id)!.state, "signed-out");
    runtime.actions.aiRemove(id);
    assert.equal(get(id), undefined);
    assert.ok(existsSync(home), "移除不删登录目录");
  } finally { await runtime.close(); }
}));

test("桌面：接口测试、保存、刷新；快照里没有 key，换地址要重填", posix, () => sandbox(async (dir) => {
  const seen: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.url} ${req.headers["x-api-key"] ?? req.headers.authorization}`);
    if (!/secret-key/.test(String(req.headers["x-api-key"] ?? req.headers.authorization))) { res.writeHead(401).end(); return; }
    res.setHeader("content-type", "application/json").end(JSON.stringify({ data: [{ id: "m-large" }, { id: "m-small" }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const runtime = await createDesktopRuntime(join(dir, "user"));
  const engines = () => runtime.snapshot().engines as Record<string, any>[];
  try {
    await assert.rejects(runtime.actions.aiProbeEndpoint("claude", { baseUrl, apiKey: "nope" }), /不认这个 API key/);
    const claude = await runtime.actions.aiSaveEndpoint("claude", { name: "网关", baseUrl, apiKey: "secret-key" });
    assert.equal(seen.at(-1), "/v1/models?limit=1000 secret-key");
    const row = engines().find((e) => e.id === claude.id)!;
    assert.deepEqual([row.state, row.endpoint.models, row.endpoint.hasKey], ["ready", ["m-large", "m-small"], true]);
    assert.deepEqual((await runtime.actions.engineModels(claude.id)).map((m) => m.id), ["m-large", "m-small"]);
    await assert.rejects(runtime.actions.aiSaveEndpoint("claude", { name: "网关", baseUrl: "http://127.0.0.2:9" }, claude.id), /重新填写/);
    const pi = await runtime.actions.aiSaveEndpoint("pi", { name: "自建", baseUrl: `${baseUrl}/v1`, apiKey: "secret-key", model: "m-small" });
    assert.equal(await runtime.actions.aiRefreshModels(pi.id), 2);
    runtime.actions.setEngine(pi.id);
    runtime.actions.setEngineChoice(pi.id, { model: "m-large" });
    assert.equal(runtime.snapshot().model, "m-large");
    assert.ok(!JSON.stringify(runtime.snapshot()).includes("secret-key"));
  } finally { await runtime.close(); server.close(); }
}));

test("模型选在会话上：一个会话换模型，开过口的另一个会话不变，新会话沿用最近的", async () => {
  const dir = mkdtempSync(join(tmpdir(), "komo-choice-"));
  try {
    const engine = fakeEngine("claude", replying());
    const app = new App({ root: dir, dataDir: dir, channel: "desktop", engines: { claude: engine }, defaultEngine: "claude", draftSessions: true });
    const a = app.session;
    app.setEngineChoice("claude", { model: "opus", effort: "high" }, a);
    app.submit("你好", a);
    const b = app.createSession();
    assert.equal(app.choiceOf("claude", b).model, "opus");
    app.setEngineChoice("claude", { model: "haiku" }, b);
    assert.deepEqual(app.choiceOf("claude", b), { model: "haiku" });
    assert.deepEqual(app.choiceOf("claude", a), { model: "opus", effort: "high" });
    assert.deepEqual(app.store.open(a.id).choiceFor("claude"), { model: "opus", effort: "high" });
    app.shutdown();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("预设的服务按 pi-ai 的目录发请求，不带网关专用的字段", async () => {
  const bodies: Record<string, unknown>[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push({ url: request.url, auth: request.headers.get("authorization"), ...JSON.parse(await request.text()) });
    return new Response('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  try {
    const brain = brainForEndpoint({ preset: "deepseek", baseUrl: "https://api.deepseek.com", apiKey: "k", model: "deepseek-v4-pro" });
    assert.equal(brain.model.contextWindow, 1_000_000);
    const s = streamBrain(brain, { systemPrompt: "s", messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { effort: "high" });
    for await (const _ of s) { /* 读完 */ }
    const result = await s.result();
    assert.equal(result.stopReason, "stop", result.errorMessage);
    assert.match(String(bodies[0].url), /^https:\/\/api\.deepseek\.com\/(v1\/)?chat\/completions$/);
    assert.equal(bodies[0].auth, "Bearer k");
    assert.equal("enable_thinking" in bodies[0], false);
  } finally { globalThis.fetch = original; }
});
