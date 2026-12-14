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
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Message } from "@earendil-works/pi-ai";

export interface MetaEntry { type: "meta"; id: string; ts: number; model?: string }
export interface MessageEntry { type: "message"; id: string; ts: number; message: Message }
export interface CompactionEntry {
  type: "compaction"; id: string; ts: number;
  summary: string;
  /** 从这条消息开始保留原文，之前的都由 summary 代替 */
  firstKeptId: string;
  tokensBefore: number;
  tokensAfter: number;
}
export type Entry = MetaEntry | MessageEntry | CompactionEntry;

export interface SessionView {
  /** 交给模型的消息：有摘要时第一条是摘要 */
  messages: Message[];
  /** 保留原文的那些消息条目，和 messages 里摘要之后的部分一一对应 */
  kept: MessageEntry[];
  compaction?: CompactionEntry;
  /** 最近一次折叠之后有没有新的模型回复；有的话它的 usage 就是真实的上下文大小 */
  answeredSinceCompaction: boolean;
}

export const SUMMARY_HEADER = "[earlier conversation, summarized]";
export const summaryMessage = (summary: string, ts = Date.now()): Message =>
  ({ role: "user", content: `${SUMMARY_HEADER}\n${summary}`, timestamp: ts });

export class Session {
  readonly entries: Entry[];
  private seq = 0;

  constructor(readonly id: string, readonly file: string, entries: Entry[] = [], private draft = false) {
    this.entries = entries;
    this.seq = entries.filter((e) => e.type !== "meta").length;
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

  appendMessages(messages: Message[]) {
    for (const message of messages) this.write({ type: "message", id: this.nextId("m"), ts: Date.now(), message });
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
    const all = this.entries.map((e, i) => ({ e, i })).filter((x): x is { e: MessageEntry; i: number } => x.e.type === "message");
    if (cIdx < 0) {
      return { messages: all.map((x) => x.e.message), kept: all.map((x) => x.e), answeredSinceCompaction: true };
    }
    const c = this.entries[cIdx] as CompactionEntry;
    const start = all.findIndex((x) => x.e.id === c.firstKeptId);
    const keptX = start < 0 ? all.filter((x) => x.i > cIdx) : all.slice(start);
    const kept = keptX.map((x) => x.e);
    return {
      messages: [summaryMessage(c.summary, c.ts), ...kept.map((e) => e.message)],
      kept, compaction: c,
      answeredSinceCompaction: keptX.some((x) => x.i > cIdx && x.e.message.role === "assistant"),
    };
  }
}

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 数据目录：KOMO_DATA_DIR，默认仓库里的 data/（不进 git） */
export const dataDir = (env: NodeJS.ProcessEnv = process.env) => (env.KOMO_DATA_DIR ? resolve(env.KOMO_DATA_DIR) : join(REPO, "data"));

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
    const file = this.path(id);
    if (!existsSync(file)) throw new Error(`没有这个会话：${id}`);
    const entries = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
    return new Session(id, file, entries);
  }

  /** 按修改时间从新到旧 */
  list(): { id: string; mtime: Date }[] {
    return readdirSync(this.dir).filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ id: f.slice(0, -6), mtime: statSync(join(this.dir, f)).mtime }))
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
}
