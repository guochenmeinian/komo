/**
 * 工作区：打开一个文件夹（或 Obsidian 库），列出里面的 Markdown 笔记和能阅读的资料。
 * 直接读写原文件，不复制。保存前核对原文，别处改过就不覆盖；删除是移到文件夹里的 .trash（Obsidian 也用它），可以拿回来。
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { resolveInRoot } from "../files.js";
import { vaultIcons, type NoteIcon } from "./icons.js";

export const STUDY = /\.(pdf|txt|tab|gp[3-8]?|gpx|musicxml|xml|mxl)$/i;
const NOTE = /\.(md|markdown)$/i;
const MAX_NOTE = 2 * 1024 * 1024;
const MAX_FILES = 3000;
const CONFLICT = "这篇笔记在别处改过，没有覆盖";

export interface FolderView { root: string; name: string; obsidian: boolean; notes: string[]; docs: string[]; more: boolean; icons: Record<string, NoteIcon> }

/**
 * 知识库自己的文件夹，教材和笔记放在一起。旧版本分在 books 和 workspaces/notes，这里搬过来，同名的改名保留。
 * books 搬空后留一个链接，以前打开过的教材按旧路径仍能找到。
 */
export function knowledgeHome(dataDir: string): string {
  const home = join(dataDir, "workspaces", "knowledge"), books = join(dataDir, "books");
  mkdirSync(home, { recursive: true });
  for (const old of [books, join(dataDir, "workspaces", "notes")]) {
    if (!lstatSync(old, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const name of readdirSync(old)) {
      if (name === ".DS_Store") { rmSync(join(old, name)); continue; }
      const ext = extname(name), stem = basename(name, ext);
      let to = join(home, name);
      for (let n = 2; existsSync(to); n++) to = join(home, `${stem} (${n})${ext}`);
      renameSync(join(old, name), to);
    }
    rmdirSync(old);
    if (old === books) symlinkSync(home, books);
  }
  return home;
}

/** Obsidian 自己记录的库列表，读不到就当没有 */
export async function obsidianVaults(file = join(homedir(), "Library/Application Support/obsidian/obsidian.json")): Promise<{ name: string; path: string }[]> {
  try {
    const { vaults } = JSON.parse(await readFile(file, "utf8")) as { vaults?: Record<string, { path?: unknown }> };
    return Object.values(vaults ?? {}).map((v) => v.path)
      .filter((p): p is string => typeof p === "string" && existsSync(p)).map((path) => ({ name: basename(path), path }));
  } catch { return []; }
}

export function folderRoot(path: string): string {
  const root = realpathSync(path);
  if (!statSync(root).isDirectory()) throw new Error("请选择文件夹");
  return root;
}

export async function viewFolder(root: string): Promise<FolderView> {
  const notes: string[] = [], docs: string[] = [];
  const queue = [root];
  while (queue.length && notes.length + docs.length < MAX_FILES) {
    const dir = queue.shift()!;
    // 子文件夹没有权限时跳过它，根目录打不开才算失败
    const entries = await readdir(dir, { withFileTypes: true }).catch((error) => { if (dir === root) throw error; return []; });
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) queue.push(full);
      else if (e.isFile() && NOTE.test(e.name)) notes.push(relative(root, full));
      else if (e.isFile() && STUDY.test(e.name)) docs.push(relative(root, full));
    }
  }
  return { root, name: basename(root), obsidian: existsSync(join(root, ".obsidian")), notes, docs, more: queue.length > 0, icons: await vaultIcons(root) };
}

async function load(root: string, path: string) {
  const full = resolveInRoot(root, path);
  if (!NOTE.test(full)) throw new Error("只能打开 Markdown 笔记");
  if (statSync(full).size > MAX_NOTE) throw new Error("笔记超过 2 MB，请在原来的应用里打开");
  const body = await readFile(full), raw = body.toString("utf8");
  if (!Buffer.from(raw, "utf8").equals(body)) throw new Error("这个文件不是 UTF-8 文本，为免损坏没有打开");
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "", crlf = raw.includes("\r\n");
  return { full, bom, crlf, text: raw.slice(bom.length).replace(/\r\n/g, "\n") };
}

export const readNote = async (root: string, path: string) => (await load(root, path)).text;

/** base 是打开时读到的原文；和磁盘上不一致说明 Obsidian 或同步改过 */
export async function writeNote(root: string, path: string, text: string, base: string): Promise<void> {
  const now = await load(root, path);
  if (now.text === text) return;
  if (now.text !== base) throw new Error(CONFLICT);
  if (Buffer.byteLength(text) > MAX_NOTE) throw new Error("笔记超过 2 MB，没有保存");
  await writeFile(now.full, now.bom + (now.crlf ? text.replace(/\n/g, "\r\n") : text), "utf8");
}

/** 库里的子文件夹，不能跑到外面或隐藏目录 */
function dirIn(base: string, dir: string) {
  const full = folderRoot(join(base, dir));
  if (full !== base && (!full.startsWith(base + sep) || relative(base, full).split(sep).some((p) => p.startsWith(".")))) throw new Error("不能放在这个文件夹");
  return full;
}

/** 移到库里另一个文件夹，返回新的相对路径 */
export async function moveFile(root: string, path: string, dir: string): Promise<string> {
  const from = resolveInRoot(root, path);
  if (!NOTE.test(from) && !STUDY.test(from)) throw new Error("只能移动笔记和资料");
  const base = folderRoot(root), to = join(dirIn(base, dir), basename(from));
  if (to === from) return relative(base, from);
  if (existsSync(to)) throw new Error("那个文件夹里已经有同名文件");
  await rename(from, to);
  // 教材的页索引跟着走
  if (existsSync(from + ".index.json") && !existsSync(to + ".index.json")) await rename(from + ".index.json", to + ".index.json");
  return relative(base, to);
}

export async function createNote(root: string, title: string, dir = ""): Promise<string> {
  const name = title.replace(/\.md$/i, "").replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, " ").replace(/^[.\s]+/, "").trim().slice(0, 80);
  if (!name) throw new Error("请给笔记起个名字");
  const base = folderRoot(root), full = dirIn(base, dir);
  try { await writeFile(join(full, name + ".md"), "", { flag: "wx" }); }
  catch (error) { throw (error as NodeJS.ErrnoException).code === "EEXIST" ? new Error("已经有同名笔记") : error; }
  return relative(base, join(full, name + ".md"));
}

export interface Trashed { from: string; to: string }

export async function trashFile(root: string, path: string): Promise<Trashed> {
  const from = resolveInRoot(root, path);
  if (!NOTE.test(from) && !STUDY.test(from)) throw new Error("只能删除笔记和资料");
  const dir = join(folderRoot(root), ".trash"), ext = extname(from), stem = basename(from, ext);
  await mkdir(dir, { recursive: true });
  let to = join(dir, stem + ext);
  for (let n = 2; existsSync(to); n++) to = join(dir, `${stem} (${n})${ext}`);
  await rename(from, to);
  return { from, to };
}

export async function restoreFile({ from, to }: Trashed): Promise<void> {
  if (existsSync(from)) throw new Error("原来的位置已经有同名文件");
  await mkdir(dirname(from), { recursive: true });
  await rename(to, from);
}
