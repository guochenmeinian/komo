import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { App } from "../src/runtime/app.js";
import { DesktopConnections } from "../src/surfaces/desktop/connections.js";

test("桌面引擎设置探测现有登录，只保存手选的可执行文件路径", { skip: process.platform === "win32" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "komo-engine-settings-"));
  const variables = ["KOMO_CODEX_BIN", "KOMO_CLAUDE_BIN"] as const;
  const before = variables.map((name) => process.env[name]);
  try {
    for (const name of variables) process.env[name] = join(dir, "missing");
    const command = join(dir, "test-codex");
    writeFileSync(command, `#!/bin/sh
case "$1" in
  --version) echo codex-cli 1.2.3 ;;
  login) echo "Logged in using ChatGPT" ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
    const file = join(dir, "settings", "coding-agents.json");
    const app = new App({ root: dir, dataDir: dir, channel: "desktop", draftSessions: true });
    const settings = new DesktopConnections(file);
    assert.deepEqual((await settings.scan(app)).map((item) => item.state), ["missing", "missing"]);
    await assert.rejects(settings.choose(app, "codex", dir), /可执行的 CLI/);
    await settings.choose(app, "codex", command);
    const saved = new DesktopConnections(file);
    const [codex] = await saved.scan(app);
    assert.deepEqual(codex, { id: "codex", path: command, manual: true, state: "ready", version: "1.2.3", login: "signed-in", method: "subscription" });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { codex: command });
    assert.ok(app.engines.codex);
    await saved.choose(app, "codex", null);
    assert.equal(app.engines.codex, undefined);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
  } finally {
    variables.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
