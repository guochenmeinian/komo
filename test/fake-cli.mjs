#!/usr/bin/env node
// 测试用的 claude / codex：登录状态写在各自的登录目录里，行为照 Claude Code 2.1 和 codex-cli 0.156 的实测输出
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const claude = basename(process.argv[1]).includes("claude");
const args = process.argv.slice(2).join(" ");
const home = (claude ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME) || join(process.env.HOME, claude ? ".claude" : ".codex");
const mark = join(home, "signed-in");
const signIn = () => { mkdirSync(home, { recursive: true }); writeFileSync(mark, ""); };
const email = `${basename(home).replace(/^\./, "")}@example.test`;
const lines = (fn) => createInterface({ input: process.stdin }).on("line", fn);

if (args === "--version") console.log(claude ? "2.1.329 (Claude Code)" : "codex-cli 0.156.1");
else if (args === "auth status --json") {
  const loggedIn = existsSync(mark);
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? "claude.ai" : "none", ...(loggedIn && { email, subscriptionType: "max" }) }));
  process.exitCode = loggedIn ? 0 : 1;
} else if (args === "auth login") {
  console.log("Opening browser to sign in…");
  console.log("If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=x");
  process.stdout.write("Paste code here if prompted > ");
  lines((code) => {
    if (code === "good-code-123#state") { signIn(); console.log("Login successful."); process.exit(0); }
    console.log(`Invalid code ${code}`); process.exit(1);
  });
} else if (args === "auth logout" || args === "logout") rmSync(mark, { force: true });
else if (args === "login status") {
  const ok = existsSync(mark);
  console.error(ok ? "Logged in using ChatGPT" : "Not logged in");
  process.exitCode = ok ? 0 : 1;
} else if (args.startsWith("app-server")) {
  const send = (m) => console.log(JSON.stringify(m));
  lines((line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: {} });
    else if (method === "account/read") send({ id, result: { account: existsSync(mark) ? { type: "chatgpt", email, planType: "plus" } : null } });
    else if (method === "account/login/start") {
      send({ id, result: params.type === "chatgpt" ? { type: "chatgpt", loginId: "L1", authUrl: "https://auth.openai.com/oauth/authorize?x=1" }
        : { type: "chatgptDeviceCode", loginId: "L1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345" } });
      setTimeout(() => { signIn(); send({ method: "account/login/completed", params: { loginId: "L1", success: true, error: null } }); }, Number(process.env.FAKE_LOGIN_MS) || 300);
    } else if (id !== undefined) send({ id, result: {} });
  });
} else process.exitCode = 2;
