/**
 * Pi 的工作区工具，照 pi-coding-agent 和 Claude Code 的那一套：read、write、edit、ls、find、grep。
 * 每一轮按这一轮会话的工作目录生成；相对路径从工作目录算，绝对路径和 ~ 也认。
 *
 *   读      哪里都能读（和 Codex 的 workspace-write 一样），只挡 komo 自己的数据目录和凭据目录
 *   写      工作目录里算 write；工作目录外算 destructive，任何模式都先问人
 *   搜索    find、grep 用 ripgrep：默认跳过 .gitignore 里的文件和隐藏目录，按修改时间从新到旧
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tool.js";
import { executable } from "../shared/executable.js";

const MAX_READ_LINES = 2000;
const MAX_LINE = 2000;
const MAX_OUTPUT = 30_000;
const MAX_FILE = 5 * 1024 * 1024;
const RG_TIMEOUT_MS = 20_000;

/** 数据目录里唯一对模型开放的部分：没选目录的会话各自的工作目录 */
export const ownWorkspaces = (dataDir: string) => join(dataDir, "workspaces");

/** 凭据和登录状态：模型的文件工具和 bash 都碰不到（ownWorkspaces 除外） */
export function protectedPaths(dataDir: string, home = homedir()) {
  return [
    dataDir,
    ...[".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".codex", ".claude", ".config/gh", ".config/gcloud", ".netrc", ".npmrc", ".pypirc", ".git-credentials", "Library/Keychains", "Library/Cookies"]
      .map((p) => join(home, p)),
  ];
}

const inside = (path: string, dir: string) => {
  const rel = relative(dir, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** 符号链接按它真正指向的地方判断；文件还不存在就看最近一个存在的上级 */
function realish(path: string) {
  let probe = path;
  const rest: string[] = [];
  while (!existsSync(probe) && dirname(probe) !== probe) { rest.unshift(probe.slice(dirname(probe).length + 1)); probe = dirname(probe); }
  try { return join(realpathSync(probe), ...rest); } catch { return path; }
}

export interface Workspace {
  /** 这个会话的工作目录 */
  cwd: string;
  /** komo 的数据目录：记忆、会话、队列 */
  dataDir: string;
}

export function workspacePath(ws: Workspace, input: string) {
  if (!input || input.includes("\0")) throw new Error("path is empty");
  const expanded = input === "~" || input.startsWith("~/") ? homedir() + input.slice(1) : input;
  const full = resolve(ws.cwd, expanded);
  const real = realish(full);
  const open = realish(ownWorkspaces(ws.dataDir));
  if (inside(real, open)) return full;
  for (const blocked of protectedPaths(ws.dataDir)) {
    if (inside(full, blocked) || inside(real, realish(blocked))) throw new Error(`${input} is private to the app or holds credentials; it cannot be opened`);
  }
  return full;
}

const writeRisk = (ws: Workspace) => ({ path }: { path: string }) => {
  try { return inside(realish(workspacePath(ws, path)), realish(ws.cwd)) ? "write" as const : "destructive" as const; } catch { return "destructive" as const; }
};

const clip = (text: string, limit = MAX_OUTPUT) =>
  text.length > limit ? `${text.slice(0, limit)}\n… [truncated ${text.length - limit} chars; narrow the search]` : text;

function looksBinary(buffer: Buffer) {
  const sample = buffer.subarray(0, 8000);
  return sample.includes(0);
}

function rg(args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
  const bin = executable("rg");
  if (!bin) throw new Error("ripgrep (rg) is not installed");
  return new Promise((resolveOut, reject) => {
    const child = spawn(bin, args, { cwd, signal, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), RG_TIMEOUT_MS);
    child.stdout.on("data", (d) => { if (out.length < MAX_OUTPUT * 4) out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || code === 1) resolveOut(out);
      else reject(new Error(err.trim() || `rg exited with ${code}`));
    });
  });
}

/** rg 输出的绝对路径换成相对工作目录的写法，模型看着短，也能直接拿回来用 */
/**
 * ripgrep 0.14+：带目录的 --glob（docs/**）只按搜索路径的相对路径匹配，传绝对路径时一个都匹配不上，所以在目标目录里搜 "."；
 * 正向的 --glob 会让它不再跳过隐藏目录，所以 .git 总是排除掉。
 */
async function rgIn(dir: string, args: string[], signal?: AbortSignal) {
  const out = await rg([...args, "--glob", "!.git", "."], dir, signal);
  return out.replace(/^\.\//gm, dir + sep);
}

const shorten = (ws: Workspace, text: string) => text.split("\n").map((line) => line.startsWith(ws.cwd + sep) ? line.slice(ws.cwd.length + 1) : line).join("\n");

export function workspaceTools(ws: Workspace): ToolDef[] {
  const read = defineTool({
    name: "read",
    risk: "read",
    description: `Read a text file. Returns numbered lines (cat -n style), ${MAX_READ_LINES} lines at most; use offset and limit for long files. Relative paths start at the working folder.`,
    parameters: Type.Object({
      path: Type.String(),
      offset: Type.Optional(Type.Integer({ minimum: 1, description: "First line to read, 1-based" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_READ_LINES })),
    }),
    run: ({ path, offset, limit }) => {
      const full = workspacePath(ws, path);
      const stat = statSync(full);
      if (stat.isDirectory()) throw new Error(`${path} is a folder; use ls`);
      if (stat.size > MAX_FILE) throw new Error(`${path} is ${Math.round(stat.size / 1024 / 1024)}MB; read a part of it with bash (head, sed -n) instead`);
      if (/\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(full)) throw new Error(`${path} is an image and this tool reads text only. If its picture is already attached to the message, look at it there. Otherwise tell the user you cannot view this file; do not try to decode it with bash`);
      const buffer = readFileSync(full);
      if (looksBinary(buffer)) throw new Error(`${path} is a binary file`);
      const lines = buffer.toString("utf8").split("\n");
      const start = (offset ?? 1) - 1;
      const slice = lines.slice(start, start + (limit ?? MAX_READ_LINES));
      if (!slice.length) return `(no lines at offset ${start + 1}; the file has ${lines.length})`;
      const body = slice.map((line, i) => `${String(start + i + 1).padStart(6)}\t${line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line}`).join("\n");
      const more = start + slice.length < lines.length ? `\n… ${lines.length - start - slice.length} more lines; read on with offset ${start + slice.length + 1}` : "";
      return clip(body) + more;
    },
  });

  const write = defineTool({
    name: "write",
    risk: writeRisk(ws),
    description: "Create or overwrite a file with the given content. Creates missing folders. Read an existing file first and prefer edit for changes to it.",
    parameters: Type.Object({ path: Type.String(), content: Type.String() }),
    run: ({ path, content }) => {
      const full = workspacePath(ws, path);
      const existed = existsSync(full);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
      return `${existed ? "Overwrote" : "Created"} ${path} (${content.split("\n").length} lines)`;
    },
  });

  const edit = defineTool({
    name: "edit",
    risk: writeRisk(ws),
    description: "Replace exact text in a file. old_text must match the file exactly, including whitespace, and be unique unless replace_all is true. Read the file first.",
    parameters: Type.Object({
      path: Type.String(),
      old_text: Type.String(),
      new_text: Type.String(),
      replace_all: Type.Optional(Type.Boolean()),
    }),
    run: ({ path, old_text, new_text, replace_all }) => {
      if (!old_text) throw new Error("old_text is empty; use write to create a file");
      if (old_text === new_text) throw new Error("old_text and new_text are the same");
      const full = workspacePath(ws, path);
      const text = readFileSync(full, "utf8");
      const count = text.split(old_text).length - 1;
      if (count === 0) throw new Error(`old_text was not found in ${path}; read the file again and copy the text exactly`);
      if (count > 1 && !replace_all) throw new Error(`old_text occurs ${count} times in ${path}; add surrounding lines to make it unique, or set replace_all`);
      writeFileSync(full, replace_all ? text.split(old_text).join(new_text) : text.replace(old_text, () => new_text));
      return `Edited ${path} (${replace_all ? count : 1} replacement${(replace_all ? count : 1) > 1 ? "s" : ""})`;
    },
  });

  const ls = defineTool({
    name: "ls",
    risk: "read",
    description: "List a folder: folders first (with a trailing /), then files with their sizes. Hidden entries are included. Default is the working folder.",
    parameters: Type.Object({ path: Type.Optional(Type.String()) }),
    run: ({ path }) => {
      const full = workspacePath(ws, path || ".");
      const entries = readdirSync(full, { withFileTypes: true });
      const dirs = entries.filter((e) => e.isDirectory()).map((e) => `${e.name}/`).sort();
      const files = entries.filter((e) => !e.isDirectory()).map((e) => {
        try { return `${e.name}  ${statSync(join(full, e.name)).size}B`; } catch { return e.name; }
      }).sort();
      const all = [...dirs, ...files];
      return all.length ? clip(all.slice(0, 500).join("\n") + (all.length > 500 ? `\n… ${all.length - 500} more` : "")) : "(empty folder)";
    },
  });

  const find = defineTool({
    name: "find",
    risk: "read",
    description: "Find files by glob, e.g. **/*.ts or src/**/test_*.py, newest first. Skips files ignored by .gitignore and hidden folders unless hidden is true. Use this instead of ls -R or find in bash.",
    parameters: Type.Object({
      pattern: Type.String({ description: "Glob relative to path" }),
      path: Type.Optional(Type.String({ description: "Folder to search, default the working folder" })),
      hidden: Type.Optional(Type.Boolean()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })),
    }),
    run: async ({ pattern, path, hidden, limit }, ctx) => {
      const dir = workspacePath(ws, path || ".");
      const out = await rgIn(dir, ["--files", "--sortr", "modified", "--glob", pattern, ...(hidden ? ["--hidden"] : [])], ctx.signal);
      const files = out.split("\n").filter(Boolean);
      const cap = limit ?? 200;
      if (!files.length) return "No files matched.";
      return shorten(ws, files.slice(0, cap).join("\n")) + (files.length > cap ? `\n… ${files.length - cap} more; narrow the pattern` : "");
    },
  });

  const grep = defineTool({
    name: "grep",
    risk: "read",
    description: "Search file contents with a regular expression (ripgrep syntax). output_mode files_with_matches (default) lists matching files, newest first; content shows matching lines with line numbers; count shows matches per file. Narrow with glob (e.g. *.ts) or type (e.g. py). Skips .gitignore'd files and hidden folders.",
    parameters: Type.Object({
      pattern: Type.String(),
      path: Type.Optional(Type.String({ description: "File or folder, default the working folder" })),
      glob: Type.Optional(Type.String()),
      type: Type.Optional(Type.String({ description: "ripgrep file type: ts, py, md, json…" })),
      output_mode: Type.Optional(Type.Union([Type.Literal("files_with_matches"), Type.Literal("content"), Type.Literal("count")])),
      ignore_case: Type.Optional(Type.Boolean()),
      context: Type.Optional(Type.Integer({ minimum: 0, maximum: 10, description: "Lines around each match, content mode" })),
      hidden: Type.Optional(Type.Boolean()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 2000, description: "At most this many output lines, default 200" })),
    }),
    run: async ({ pattern, path, glob, type, output_mode, ignore_case, context, hidden, limit }, ctx) => {
      const target = workspacePath(ws, path || ".");
      const mode = output_mode ?? "files_with_matches";
      const args = [
        ...(mode === "files_with_matches" ? ["--files-with-matches", "--sortr", "modified"] : mode === "count" ? ["--count"] : ["--line-number", "--no-heading", "--max-columns", "400", "--max-columns-preview"]),
        ...(ignore_case ? ["--ignore-case"] : []), ...(glob ? ["--glob", glob] : []), ...(type ? ["--type", type] : []),
        ...(hidden ? ["--hidden"] : []), ...(mode === "content" && context ? ["--context", String(context)] : []),
        "--regexp", pattern,
      ];
      const out = statSync(target).isDirectory() ? await rgIn(target, args, ctx.signal) : await rg([...args, target], ws.cwd, ctx.signal);
      const lines = shorten(ws, out).split("\n").filter(Boolean);
      const cap = limit ?? 200;
      if (!lines.length) return "No matches.";
      return clip(lines.slice(0, cap).join("\n")) + (lines.length > cap ? `\n… ${lines.length - cap} more lines; narrow with path, glob or a tighter pattern` : "");
    },
  });

  return [read, write, edit, ls, find, grep].map((tool) => ({ ...tool, source: "workspace" }));
}
