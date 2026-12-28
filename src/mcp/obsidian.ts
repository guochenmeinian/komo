/**
 * 内置的 Obsidian MCP 服务：直接读写一个 vault 文件夹里的 Markdown，不需要 Obsidian 开着或装插件。
 * 和别的 MCP 一样走协议（进程内的 InMemoryTransport），工具名是 obsidian__search_notes 这样。
 *
 *   search_notes  文件名和内容里搜（ripgrep），按命中数排
 *   read_note     路径或笔记名（[[笔记名]] 的写法也行）
 *   write_note    create / overwrite / append / prepend
 *   list_notes    某个文件夹下，最近改过的在前
 *   backlinks     哪些笔记链接到它（[[名字]] 或 [](名字.md)）
 *   daily_note    今天的日记：读，或追加一行；照 .obsidian/daily-notes.json 的文件夹
 * 路径只能在 vault 里，.obsidian/ 不碰。
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { connectMcp, type McpConnection } from "./connection.js";

const rg = promisify(execFile);
const MAX = 30_000;

export function obsidianVault(path: string): string {
  const vault = resolve(path.replace(/^~(?=$|\/)/, process.env.HOME ?? "~"));
  if (!existsSync(vault) || !statSync(vault).isDirectory()) throw new Error(`vault 不存在：${vault}`);
  return realpathSync(vault);
}

function inside(vault: string, note: string, mustExist: boolean): string {
  const withExt = /\.(md|canvas)$/i.test(note) ? note : `${note}.md`;
  const full = resolve(vault, withExt.replace(/^\/+/, ""));
  const rel = relative(vault, full);
  if (rel.startsWith("..") || rel.split(sep)[0] === ".obsidian") throw new Error(`not inside the vault: ${note}`);
  if (existsSync(full) && relative(vault, realpathSync(full)).startsWith("..")) throw new Error(`links outside the vault: ${note}`);
  if (mustExist && !existsSync(full)) throw new Error(`no note at ${rel}`);
  return full;
}

function notes(vault: string, dir = vault): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".")) return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? notes(vault, p) : e.name.endsWith(".md") ? [p] : [];
  });
}

/** 路径或 [[笔记名]]：先按路径找，找不到再按文件名在整个 vault 里找 */
function locate(vault: string, note: string): string {
  const name = note.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
  const direct = inside(vault, name, false);
  if (existsSync(direct)) return direct;
  const hits = notes(vault).filter((p) => basename(p, ".md").toLowerCase() === basename(name, ".md").toLowerCase());
  if (!hits.length) throw new Error(`no note named ${name}`);
  if (hits.length > 1) throw new Error(`${hits.length} notes are named ${name}: ${hits.map((p) => relative(vault, p)).join(", ")}; give the path`);
  return hits[0];
}

function dailyNote(vault: string, now = new Date()): string {
  let folder = "";
  try { folder = (JSON.parse(readFileSync(join(vault, ".obsidian", "daily-notes.json"), "utf8")) as { folder?: string }).folder ?? ""; } catch { /* 没设置就放根目录 */ }
  const day = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return inside(vault, join(folder, `${day}.md`), false);
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s.length > MAX ? `${s.slice(0, MAX)}\n…[clipped]` : s }] });

export function obsidianServer(vault: string): McpServer {
  const server = new McpServer({ name: "obsidian", version: "0.1.0" });
  const rel = (p: string) => relative(vault, p);
  const read = { readOnlyHint: true };

  server.registerTool("search_notes", {
    description: "Search the Obsidian vault: note names and contents (case-insensitive), most matches first. Use words likely to appear in the note; #tag finds tags.",
    inputSchema: { query: z.string(), limit: z.number().int().optional() },
    annotations: read,
  }, async ({ query, limit }) => {
    const max = Math.min(50, limit ?? 15);
    const byName = notes(vault).filter((p) => rel(p).toLowerCase().includes(query.toLowerCase())).map((p) => `${rel(p)} (name)`);
    const out = await rg("rg", ["--count-matches", "-i", "-F", "--glob", "*.md", "--glob", "!.obsidian", "--", query, "."], { cwd: vault, maxBuffer: 8 << 20 }).then((r) => r.stdout, () => "");
    const counted = out.split("\n").filter(Boolean).map((l) => { const i = l.lastIndexOf(":"); return { path: l.slice(0, i).replace(/^\.\//, ""), n: Number(l.slice(i + 1)) }; })
      .sort((a, b) => b.n - a.n).slice(0, max);
    const lines = await Promise.all(counted.map(async ({ path, n }) => {
      const hit = await rg("rg", ["-i", "-F", "-m", "2", "--", query, path], { cwd: vault }).then((r) => r.stdout.trim().split("\n").map((l) => `    ${l.trim().slice(0, 200)}`).join("\n"), () => "");
      return `${path} (${n} matches)\n${hit}`;
    }));
    return text([...byName.slice(0, 10), ...lines].join("\n") || "(nothing found)");
  });

  server.registerTool("read_note", {
    description: "Read one note by path (Projects/komo.md) or by name (komo, or [[komo]]).",
    inputSchema: { note: z.string() },
    annotations: read,
  }, ({ note }) => { const p = locate(vault, note); return text(`${rel(p)}\n\n${readFileSync(p, "utf8")}`); });

  server.registerTool("write_note", {
    description: "Write a note. create fails if it exists; overwrite replaces it; append and prepend add text (prepend goes after any frontmatter). Use Obsidian Markdown: [[links]], #tags.",
    inputSchema: { path: z.string(), content: z.string(), mode: z.enum(["create", "overwrite", "append", "prepend"]).optional() },
    annotations: { readOnlyHint: false, destructiveHint: true },
  }, ({ path, content, mode = "create" }) => {
    const p = inside(vault, path, false);
    const old = existsSync(p) ? readFileSync(p, "utf8") : null;
    if (mode === "create" && old !== null) throw new Error(`${rel(p)} already exists; use append or overwrite`);
    let next = content;
    if (old !== null && mode === "append") next = `${old.replace(/\n*$/, "\n")}${content}\n`;
    if (old !== null && mode === "prepend") {
      const front = /^---\n[\s\S]*?\n---\n/.exec(old)?.[0] ?? "";
      next = `${front}${content}\n${old.slice(front.length)}`;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, next);
    return text(`${mode === "create" || old === null ? "created" : `${mode === "overwrite" ? "overwrote" : `${mode}ed`}`} ${rel(p)}`);
  });

  server.registerTool("list_notes", {
    description: "List notes in a folder of the vault (whole vault when omitted), most recently changed first.",
    inputSchema: { folder: z.string().optional(), limit: z.number().int().optional() },
    annotations: read,
  }, ({ folder, limit }) => {
    const dir = folder ? dirname(inside(vault, join(folder, "x"), false)) : vault;
    if (!existsSync(dir)) throw new Error(`no folder ${folder}`);
    const all = notes(vault, dir).map((p) => ({ p, t: statSync(p).mtimeMs })).sort((a, b) => b.t - a.t);
    return text(all.slice(0, Math.min(200, limit ?? 50)).map(({ p, t }) => `${rel(p)} · ${new Date(t).toISOString().slice(0, 10)}`).join("\n") + (all.length > (limit ?? 50) ? `\n… ${all.length} notes in all` : "") || "(no notes)");
  });

  server.registerTool("backlinks", {
    description: "Notes that link to this note, with the linking line.",
    inputSchema: { note: z.string() },
    annotations: read,
  }, async ({ note }) => {
    const name = basename(locate(vault, note), ".md");
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const out = await rg("rg", ["-n", "-i", "--glob", "*.md", "--glob", "!.obsidian", "-e", `\\[\\[${esc}(\\|[^\\]]*|#[^\\]]*)?\\]\\]`, "-e", `\\]\\(([^)]*/)?${esc.replace(/ /g, "(%20| )")}\\.md\\)`, "."], { cwd: vault }).then((r) => r.stdout, () => "");
    return text(out.trim().split("\n").filter(Boolean).map((l) => l.replace(/^\.\//, "").slice(0, 300)).join("\n") || `(nothing links to ${name})`);
  });

  server.registerTool("daily_note", {
    description: "Today's daily note: read it, or append a line to it (created if missing).",
    inputSchema: { append: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, ({ append }) => {
    const p = dailyNote(vault);
    if (append) {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, `${existsSync(p) ? readFileSync(p, "utf8").replace(/\n*$/, "\n") : ""}${append}\n`);
      return text(`appended to ${rel(p)}`);
    }
    return text(existsSync(p) ? `${rel(p)}\n\n${readFileSync(p, "utf8")}` : `(${rel(p)} does not exist yet)`);
  });
  return server;
}

export async function connectObsidian(name: string, vaultPath: string, allowTools?: readonly string[]): Promise<McpConnection> {
  const [client, server] = InMemoryTransport.createLinkedPair();
  const mcp = obsidianServer(obsidianVault(vaultPath));
  await mcp.connect(server);
  const connection = await connectMcp(name, client, allowTools);
  return { ...connection, close: async () => { await connection.close(); await mcp.close(); } };
}
