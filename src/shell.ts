/**
 * bash 工具：命令跑在 macOS 的 sandbox-exec 里，由操作系统限制它能碰什么，不靠模型自觉。和 Codex 的 workspace-write 一致：
 *
 *   写    只能写这个会话的工作目录、/dev/null 这类设备、本用户的系统临时目录（HOME 和 TMPDIR 指到那里，缓存不落进项目）
 *   读    哪里都能读，只挡 komo 的数据目录和凭据目录（~/.ssh、~/.codex、钥匙串…），这些也写不了
 *   网络  全部禁止；联网用 web_search、web_fetch
 *   其他  工作目录是会话的工作目录；超时 30 秒；输出最后加一行退出码
 *
 * 不是 macOS 或者没有 sandbox-exec 时不提供这个工具，宁可没有也不在沙盒外跑。
 * 风险是 destructive：auto 模式下每次先问；full 模式下不问，但沙盒照样生效。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tools.js";
import { ownWorkspaces, protectedPaths, type Workspace } from "./workspace-tools.js";

const q = (p: string) => JSON.stringify(p); // SBPL 的字符串和 JSON 一样用双引号和反斜杠转义

/** 本用户的系统临时目录，例如 /var/folders/8t/…/T/ */
const userTemp = () => {
  const r = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().replace(/\/$/, "") : "";
};

/** sandbox-exec 的规则（SBPL）：后面的规则覆盖前面的 */
export function sandboxProfile(cwd: string, blocked: readonly string[], temp = userTemp(), reopened: readonly string[] = []): string {
  const temps = temp ? ` (subpath ${q(temp)}) (subpath ${q(temp.replace(/^\/var\//, "/private/var/"))})` : "";
  const deny = blocked.map((p) => ` (subpath ${q(p)})`).join("");
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny file-write*)",
    `(allow file-write* (subpath ${q(cwd)})${temps} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`,
    ...(deny ? [`(deny file-read*${deny})`, `(deny file-write*${deny})`] : []),
    ...reopened.flatMap((p) => [`(allow file-read* (subpath ${q(p)}))`, ...(cwd === p || cwd.startsWith(p + "/") ? [`(allow file-write* (subpath ${q(cwd)}))`] : [])]),
  ].join("\n");
}

export const sandboxAvailable = () =>
  process.platform === "darwin" && spawnSync("/usr/bin/which", ["sandbox-exec"]).status === 0;

export interface ShellResult { code: number | null; output: string; timedOut: boolean }

export function runSandboxed(command: string, cwd: string, blocked: readonly string[], timeoutMs = 30_000, signal?: AbortSignal, reopened: readonly string[] = []): Promise<ShellResult> {
  const tmp = join(userTemp() || tmpdir(), "komo-bash");
  mkdirSync(tmp, { recursive: true });
  return new Promise((resolve) => {
    const child = spawn("sandbox-exec", ["-p", sandboxProfile(cwd, blocked, undefined, reopened), "/bin/bash", "-c", command], {
      cwd, signal,
      env: { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8" },
    });
    let output = "", timedOut = false;
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, output, timedOut }); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: null, output: `${output}${e.message}`, timedOut }); });
  });
}

/** 没有沙盒就返回 null */
export function bashTool(ws: Workspace, timeoutMs = 30_000): ToolDef | null {
  if (!sandboxAvailable()) return null;
  const blocked = protectedPaths(ws.dataDir);
  const reopened = [ownWorkspaces(ws.dataDir)];
  const t = defineTool({
    name: "bash",
    description: `Run a bash command in a sandbox, with the working folder as the current directory. It can write only inside the working folder, can read the rest of the computer except credentials, and has no network (use web_search / web_fetch). Use it to run scripts, tests, git, builds, and pipelines; prefer read, find and grep for looking at files. ${timeoutMs / 1000}s timeout.`,
    parameters: Type.Object({ command: Type.String() }),
    run: async ({ command }, ctx) => {
      const r = await runSandboxed(command, ws.cwd, blocked, timeoutMs, ctx.signal, reopened);
      const tail = r.timedOut ? `[timed out after ${timeoutMs / 1000}s]` : `[exit ${r.code}]`;
      return `${r.output.trimEnd()}${r.output.trim() ? "\n" : ""}${tail}`;
    },
  });
  return { ...t, source: "sandbox", risk: "destructive" };
}
