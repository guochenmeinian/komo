/**
 * 会话存盘：一个会话一个 JSONL 文件，只往后追加，原始消息永远不删。
 *
 *   data/sessions/<id>.jsonl
 *   {"type":"meta","id":"2c18a3d3","ts":1797235000000,"model":"turing/gpt-5.4-mini"}
 *   {"type":"message","id":"m1","ts":...,"message":{"role":"user","content":"..."}}
 *   {"type":"compaction","id":"c1","ts":...,"summary":"## Goal ...","firstKeptId":"m31","tokensBefore":98000,"tokensAfter":21000}
 *
 * 模型看到的上下文（view）= 最近一次折叠的摘要 + firstKeptId 之后的原始消息；没折叠过就是全部消息。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { dataDir } from "../shared/paths.js";
import type { EngineId } from "../shared/engine-id.js";
import type { EngineChoice } from "../engines/contract.js";
import { summaryMessage, type CompactionEntry, type MessageEntry, type SessionView } from "../harness/history.js";

export interface MetaEntry { type: "meta"; id: string; ts: number; model?: string }
export interface EngineEntry { type: "engine"; id: string; engine: EngineId; cursor?: string; workspace?: string; ts: number }
/** 这个会话在某个引擎上用的模型、推理强度；别的会话改了不影响它 */
export interface ChoiceEntry { type: "choice"; id: string; engine: EngineId; choice: EngineChoice; ts: number }
/** 会话的工作目录：引擎从这里启动，文件工具的相对路径从这里算 */
export interface FolderEntry { type: "folder"; id: string; path: string; ts: number }
/** null 跟随全局连接，[] 禁用全部应用，其他值为明确选中的 MCP 工具。 */
export interface McpEntry { type: "mcp"; id: string; tools: string[] | null; ts: number }
export interface TitleEntry { type: "title"; id: string; title: string; ts: number }
/** 这一轮被中断后整条重试了：原始记录留着，但不再显示 */
export interface RetryEntry { type: "retry"; id: string; turnId: string; ts: number }
export type Entry = RetryEntry | TitleEntry | MetaEntry | MessageEntry | CompactionEntry | EngineEntry | ChoiceEntry | FolderEntry | McpEntry;

export class Session {
  readonly entries: Entry[];
  private seq = 0;

  constructor(readonly id: string, readonly file: string, entries: Entry[] = [], private draft = false) {
    this.entries = entries;
    this.seq = entries.filter((e) => e.type !== "meta").length;
  }

  /** Another local worker may have advanced the same transcript while we were queued. */
  refresh() {
    if (this.draft) return;
    const records = readEntries(this.file);
    this.entries.length = 0;
    for (const entry of records) this.entries.push(entry);
    this.seq = records.filter((e) => e.type !== "meta").length;
  }

  private nextId(prefix: string) { return `${prefix}${++this.seq}`; }

  private write(e: Entry) {
    const records = this.draft ? [...this.entries, e] : [e];
    appendFileSync(this.file, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
    this.draft = false;
    this.entries.push(e);
  }

  appendMeta(model?: string) {
    const meta: MetaEntry = { type: "meta", id: this.id, ts: Date.now(), model };
    if (this.draft) this.entries.push(meta);
    else this.write(meta);
  }

  /** A send receipt must point to a session which can be reopened after a restart. */
  persistDraft() {
    if (!this.draft) return;
    appendFileSync(this.file, this.entries.map((record) => JSON.stringify(record)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
    this.draft = false;
  }

  rename(value: string) {
    const title = value.trim().replace(/\s+/g, " ");
    if (!title || title.length > 80) throw Error("会话名应为 1 到 80 个字符");
    this.write({ type: "title", id: this.nextId("t"), title, ts: Date.now() });
  }

  appendMessages(messages: Message[], turnId?: string) {
    for (const message of messages) this.write({ type: "message", id: this.nextId("m"), ts: Date.now(), ...(turnId && { turnId }), message });
  }

  retried(turnId: string) { this.write({ type: "retry", id: this.nextId("r"), turnId, ts: Date.now() }); }

  /** 重试过的旧轮次。跑过工具的那些仍要给模型看，免得它不知道哪些操作已经做过 */
  replacedTurns({ forModel = false } = {}) {
    const turns = new Set(this.entries.flatMap((e) => e.type === "retry" ? [e.turnId] : []));
    if (forModel && turns.size) for (const e of this.entries) if (e.type === "message" && e.turnId && e.message.role === "toolResult") turns.delete(e.turnId);
    return turns;
  }

  get execution(): EngineEntry | undefined {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.type === "engine") return entry;
    }
  }

  setExecution(engine: EngineId, cursor?: string, workspace?: string) {
    const current = this.execution;
    if (current?.engine === engine && current.cursor === cursor && current.workspace === workspace) return;
    const entry: EngineEntry = { type: "engine", id: this.nextId("e"), engine, cursor, workspace, ts: Date.now() };
    if (this.draft) this.entries.push(entry);
    else this.write(entry);
  }

  choiceFor(engine: EngineId): EngineChoice | undefined {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.type === "choice" && entry.engine === engine) return entry.choice;
    }
  }

  setChoice(engine: EngineId, choice: EngineChoice) {
    const current = this.choiceFor(engine);
    if (current && JSON.stringify(current) === JSON.stringify(choice)) return;
    const entry: ChoiceEntry = { type: "choice", id: this.nextId("h"), engine, choice, ts: Date.now() };
    if (this.draft) this.entries.push(entry);
    else this.write(entry);
  }

  get mcpSelection(): string[] | null {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.type === "mcp") return entry.tools;
    }
    return null;
  }

  setMcpSelection(tools: string[] | null) {
    if (JSON.stringify(this.mcpSelection) === JSON.stringify(tools)) return;
    const entry: McpEntry = { type: "mcp", id: this.nextId("t"), tools, ts: Date.now() };
    if (this.draft) this.entries.push(entry);
    else this.write(entry);
  }

  get folder(): string | undefined {
    for (let index = this.entries.length - 1; index >= 0; index--) {
      const entry = this.entries[index];
      if (entry.type === "folder") return entry.path;
    }
  }

  setFolder(path: string) {
    if (this.folder === path) return;
    const entry: FolderEntry = { type: "folder", id: this.nextId("f"), path, ts: Date.now() };
    if (this.draft) this.entries.push(entry);
    else this.write(entry);
  }

  appendCompaction(c: Omit<CompactionEntry, "type" | "id" | "ts">): CompactionEntry {
    const e: CompactionEntry = { type: "compaction", id: this.nextId("c"), ts: Date.now(), ...c };
    this.write(e);
    return e;
  }

  get messageCount() { return this.entries.filter((e) => e.type === "message").length; }

  view(): SessionView {
    let cIdx = -1;
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i].type === "compaction") { cIdx = i; break; }
    const replaced = this.replacedTurns({ forModel: true });
    const all = this.entries.map((e, i) => ({ e, i })).filter((x): x is { e: MessageEntry; i: number } => x.e.type === "message");
    const live = (x: { e: MessageEntry }) => !x.e.turnId || !replaced.has(x.e.turnId);
    if (cIdx < 0) {
      const kept = all.filter(live).map((x) => x.e);
      return { messages: kept.map((e) => e.message), kept, answeredSinceCompaction: true };
    }
    const c = this.entries[cIdx] as CompactionEntry;
    const start = all.findIndex((x) => x.e.id === c.firstKeptId);
    const keptX = (start < 0 ? all.filter((x) => x.i > cIdx) : all.slice(start)).filter(live);
    const kept = keptX.map((x) => x.e);
    return {
      messages: [summaryMessage(c.summary, c.ts), ...kept.map((e) => e.message)],
      kept, compaction: c,
      answeredSinceCompaction: keptX.some((x) => x.i > cIdx && x.e.message.role === "assistant"),
    };
  }
}

const readEntries = (file: string) =>
  readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Entry);

export class SessionStore {
  readonly dir: string;

  /** dir 默认 KOMO_DATA_DIR/sessions，KOMO_DATA_DIR 默认仓库里的 data/ */
  constructor(dir?: string, env: NodeJS.ProcessEnv = process.env) {
    this.dir = dir ?? join(dataDir(env), "sessions");
    mkdirSync(this.dir, { recursive: true });
  }

  private path(id: string) { return join(this.dir, `${id}.jsonl`); }

  create(model?: string, { draft = false } = {}): Session {
    const id = randomUUID().slice(0, 8);
    const s = new Session(id, this.path(id), [], draft);
    s.appendMeta(model);
    return s;
  }

  open(id: string): Session {
    if (!/^[a-f0-9]{8}$/.test(id)) throw new Error(`没有这个会话：${id}`);
    const file = this.path(id);
    if (!existsSync(file)) throw new Error(`没有这个会话：${id}`);
    return new Session(id, file, readEntries(file));
  }

  /** 按修改时间从新到旧 */
  list() {
    return readdirSync(this.dir).filter((f) => f.endsWith(".jsonl"))
      .map((f) => {
        const { mtime, mtimeMs, size } = statSync(join(this.dir, f));
        return { id: f.slice(0, -6), mtime, revision: `${mtimeMs}:${size}` };
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  }

  latest({ withMessages = false } = {}): Session | null {
    const sessions = this.list();
    if (!withMessages) return sessions.length ? this.open(sessions[0].id) : null;
    for (const { id } of sessions) {
      let session;
      try { session = this.open(id); } catch { continue; }
      if (session.messageCount) return session;
    }
    return null;
  }

  trash(id: string) {
    if (!/^[a-f0-9]{8}$/.test(id)) throw new Error("无效的会话编号");
    const dir = join(this.dir, "trash");
    const destination = join(dir, `${id}.jsonl`);
    mkdirSync(dir, { recursive: true });
    if (existsSync(destination)) throw new Error("回收站里已有同编号的会话");
    renameSync(this.path(id), destination);
  }

  /** 从回收站拿回来（删除后的「撤销」） */
  restore(id: string) {
    if (!/^[a-f0-9]{8}$/.test(id)) throw new Error("无效的会话编号");
    const source = join(this.dir, "trash", `${id}.jsonl`);
    if (!existsSync(source)) throw new Error("回收站里没有这段对话");
    if (existsSync(this.path(id))) throw new Error("这段对话已经在列表里了");
    renameSync(source, this.path(id));
  }
}
