/**
 * 从 Finder 打开的应用只有一条很短的 PATH，找不到 claude、codex、npx。照 OpenMausBot 的 server/env-path.ts：
 * 问一次登录 shell 的 PATH，再补上几个常见的安装目录。原有的目录排在前面，已经能找到的程序不会变。
 * 终端里设的代理也一起拿来，不然双击打开时下载视频和连模型都不走代理。
 */
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const MARK = "__KOMO_PATH__";
const PROXY = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "all_proxy", "no_proxy"];

function knownDirs(home = homedir()) {
  let nvm: string[] = [];
  const base = join(home, ".nvm", "versions", "node");
  try { nvm = readdirSync(base).filter((v) => v.startsWith("v")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((v) => join(base, v, "bin")); } catch { /* 没装 nvm */ }
  return [...[".local/bin", ".npm-global/bin", ".claude/local", ".volta/bin", ".bun/bin", ".asdf/shims", ".local/share/mise/shims"].map((d) => join(home, d)),
    "/opt/homebrew/bin", "/usr/local/bin", ...nvm];
}

export const mergePath = (...parts: string[]) => [...new Set(parts.flatMap((p) => p.split(delimiter)).filter(Boolean))].join(delimiter);

export async function loadShellPath(env: NodeJS.ProcessEnv = process.env) {
  if (process.platform === "win32") return;
  const shell = env.SHELL || "/bin/zsh";
  const [found = "", ...proxies] = await new Promise<string[]>((resolve) => {
    const child = execFile(shell, ["-ilc", `printf '${MARK}%s' "$PATH" ${PROXY.map((k) => `"$${k}"`).join(" ")} ''`], { timeout: 5000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 }, (_error, stdout) => {
      resolve(stdout.split(MARK).slice(1));
    });
    child.stdin?.end();
  });
  PROXY.forEach((k, i) => { const v = proxies[i]?.trim(); if (v && !env[k]) env[k] = v; });
  env.PATH = mergePath(env.PATH ?? "", found, knownDirs().join(delimiter));
}
