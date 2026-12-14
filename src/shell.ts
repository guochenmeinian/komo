/**
 * bash 工具：命令跑在 macOS 的 sandbox-exec 里，由操作系统限制它能碰什么，不靠模型自觉。
 *
 *   写    只能写 root（sandbox 目录）、/dev/null 这类设备、本用户的系统临时目录（xcrun 之类要写缓存）；
 *         root/.tmp 当 TMPDIR 和 HOME，程序的缓存不会落在 sandbox 根上
 *   读    家目录下只能读 root；系统目录（/usr、/bin、/opt/homebrew…）照常能读，所以 python3、grep 能用
 *   网络  全部禁止
 *   其他  工作目录是 root；超时 30 秒；输出最后加一行退出码
 *
 * 不是 macOS 或者没有 sandbox-exec 时不提供这个工具，宁可没有也不在沙盒外跑。
 * 风险是 destructive：auto 模式下每次先问；full 模式下不问，但沙盒照样生效。
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tools.js";

const q = (p: string) => JSON.stringify(p); // SBPL 的字符串和 JSON 一样用双引号和反斜杠转义

/** 本用户的系统临时目录，例如 /var/folders/8t/…/T/ */
const userTemp = () => {
  const r = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().replace(/\/$/, "") : "";
};

/** sandbox-exec 的规则（SBPL）：后面的规则覆盖前面的 */
export function sandboxProfile(root: string, home = homedir(), temp = userTemp()): string {
  const ancestors: string[] = [];
  for (let d = dirname(root); d.startsWith(home) && d !== dirname(home); d = dirname(d)) ancestors.push(d);
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny file-write*)",
    `(allow file-write* (subpath ${q(root)})${temp ? ` (subpath ${q(temp)}) (subpath ${q(temp.replace(/^\/var\//, "/private/var/"))})` : ""} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`,
    `(deny file-read* (subpath ${q(home)}))`,
    // 祖先目录只放行"看见目录本身"，否则 cd 进 root 都会失败
    `(allow file-read* (subpath ${q(root)})${ancestors.map((d) => ` (literal ${q(d)})`).join("")})`,
  ].join("\n");
}

export const sandboxAvailable = () =>
  process.platform === "darwin" && spawnSync("/usr/bin/which", ["sandbox-exec"]).status === 0;

export interface ShellResult { code: number | null; output: string; timedOut: boolean }

export function runSandboxed(command: string, root: string, timeoutMs = 30_000, signal?: AbortSignal): Promise<ShellResult> {
  const tmp = join(root, ".tmp");
  mkdirSync(tmp, { recursive: true });
  return new Promise((resolve) => {
    const child = spawn("sandbox-exec", ["-p", sandboxProfile(root), "/bin/bash", "-c", command], {
      cwd: root, signal,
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
export function bashTool(root: string, timeoutMs = 30_000): ToolDef | null {
  if (!sandboxAvailable()) return null;
  const t = defineTool({
    name: "bash",
    description: `Run a bash command in a sandbox. Working directory is ${root}. It can only write inside that directory, cannot read the rest of the user's home folder, and has no network. Use it for things the file tools can't do: running python3 scripts, wc, grep, sort, zip, and similar. ${timeoutMs / 1000}s timeout.`,
    parameters: Type.Object({ command: Type.String() }),
    run: async ({ command }, ctx) => {
      const r = await runSandboxed(command, root, timeoutMs, ctx.signal);
      const tail = r.timedOut ? `[timed out after ${timeoutMs / 1000}s]` : `[exit ${r.code}]`;
      return `${r.output.trimEnd()}${r.output.trim() ? "\n" : ""}${tail}`;
    },
  });
  return { ...t, source: "sandbox", risk: "destructive" };
}
