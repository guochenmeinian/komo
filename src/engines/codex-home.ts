/**
 * komo 自己的 CODEX_HOME，照 OpenMausBot 的 server/drivers/codex-shared-home.ts（简化版）。
 * Codex 和 ChatGPT 应用会把 ~/.codex 里的每个会话都列进历史，所以 komo 的会话、数据库放在 data/codex-home；
 * 其余的（登录 auth.json、config.toml、skills、plugins、MCP 登录）链接到你自己的 ~/.codex，用起来和你的 Codex 一样。
 */
import { mkdirSync, readdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** 会话和历史列表（codex-cli 0.156）：每个家各一份，不链接 */
const CHATS = new Set(["sessions", "archived_sessions", "sqlite", "shell_snapshots", "thread-writer-locks", "history.jsonl",
  "session_index.jsonl", "session_index.jsonl.lock", ".sqlite-maintenance.lock"]);
/** 你自己写给 Codex 的指令，Codex 每轮都会加上；komo 有自己的系统提示词 */
const USER_INSTRUCTIONS = new Set(["AGENTS.md", "AGENTS.override.md"]);
const LOCAL = new Set(["log", "tmp", ".DS_Store"]);
const apart = (name: string) => CHATS.has(name) || USER_INSTRUCTIONS.has(name) || LOCAL.has(name) || name.startsWith("memories") || /\.sqlite(-wal|-shm|-journal)?$/.test(name);

export function prepareCodexHome(own: string, shared = process.env.CODEX_HOME || join(homedir(), ".codex")): string {
  mkdirSync(own, { recursive: true, mode: 0o700 });
  let names: string[] = [];
  try { names = readdirSync(shared); } catch { return own; }
  if (resolve(own).startsWith(resolve(shared))) return own;
  const linkOf = (path: string) => { try { return readlinkSync(path); } catch { return undefined; } };
  // 项目放在 iCloud 同步的文件夹里时，反复删了重建会让 iCloud 留下「config 2.toml」这样的副本：对的链接不动，副本清掉；以前链过、现在要分开的（Codex 的记忆）也断开
  for (const name of readdirSync(own)) {
    const target = linkOf(join(own, name));
    if (target && dirname(target) === resolve(shared) && (basename(target) !== name || apart(name))) unlinkSync(join(own, name));
  }
  for (const name of names) {
    if (apart(name)) continue;
    const path = join(own, name), target = linkOf(path);
    if (target === join(shared, name)) continue;
    if (target) unlinkSync(path);
    try { symlinkSync(join(shared, name), path); } catch { /* 已经有自己的一份，或者拿不到：让 Codex 用现有的 */ }
  }
  return own;
}

/** Codex 0.156 把数据库放在 CODEX_SQLITE_HOME（没设就跟着 CODEX_HOME）；用户环境里设过的话也要改到这里，会话列表才不会混进去 */
export const codexHomeEnv = (home: string) => ({ CODEX_HOME: home, CODEX_SQLITE_HOME: home });
