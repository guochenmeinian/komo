/**
 * 记忆：关于用户、跨会话都该记得的事实。一条一行存在 MEMORY.md，人能直接读和改。
 *
 *   data/memory/MEMORY.md
 *   - m1 [2026-12-14] 用户叫阿明 ← "我叫阿明" (a5e6bb8b)
 *     id  日期          事实          用户原话     来源会话
 *
 * 写入有两条路，都要求带用户原话，原话必须能在用户说过的话里逐字找到，找不到就拒绝，防止模型把猜的当事实：
 *   remember / forget   对话中的工具，用户说"记住…"或"那条不对"时模型调用
 *   extractMemories     每轮结束后单独一次模型调用，从这一轮里挑值得记的；Langfuse 里是一条 memory trace
 * 忘掉的条目移到 archive.md，不直接删。
 * 读：记忆变了才放进下一条用户消息前面的 <context> 里（见 context.ts），不放系统提示词，缓存不失效。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import type { Brain } from "./model.js";
import { defineTool, type ToolDef } from "./tools.js";
import { inSpan, json } from "./trace.js";

export interface Fact { id: string; date: string; text: string; quote: string; session?: string }

const LINE = /^- (m\d+) \[(\d{4}-\d{2}-\d{2})\] (.+?) ← "(.*)"(?: \((\w+)\))?$/;
const clean = (s: string) => s.replace(/\s+/g, " ").replace(/"/g, "”").trim();

export class Memory {
  readonly file: string;
  readonly archive: string;
  private list: Fact[] = [];

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "MEMORY.md");
    this.archive = join(dir, "archive.md");
    this.load();
  }

  /** 每次读都从文件重新加载，人手改过也能生效；格式不对的行忽略 */
  load() {
    this.list = existsSync(this.file)
      ? readFileSync(this.file, "utf8").split("\n").map((l) => LINE.exec(l.trim())).filter((m) => m !== null)
        .map((m) => ({ id: m[1], date: m[2], text: m[3], quote: m[4], ...(m[5] ? { session: m[5] } : {}) }))
      : [];
  }

  get facts(): readonly Fact[] { return this.list; }
  find(id: string) { return this.list.find((f) => f.id === id); }

  private save() {
    mkdirSync(this.dir, { recursive: true }); // 目录可能在运行中被人挪走或删掉
    writeFileSync(this.file, `# komo memory\n\n${this.list.map(Memory.line).join("\n")}${this.list.length ? "\n" : ""}`);
  }

  static line(f: Fact) { return `- ${f.id} [${f.date}] ${f.text} ← "${f.quote}"${f.session ? ` (${f.session})` : ""}`; }

  /** 加一条；replaces 给了就先把旧的移进归档。同样的事实已经有了就返回旧的那条 */
  add(input: { text: string; quote: string; session?: string; replaces?: string }, now = new Date()): Fact {
    this.load();
    const text = clean(input.text), quote = clean(input.quote);
    const same = this.list.find((f) => f.text === text);
    if (same) return same;
    if (input.replaces) this.forget(input.replaces, `replaced by: ${text}`, now);
    // id 永不复用：归档里用过的也算
    const archived = existsSync(this.archive) ? [...readFileSync(this.archive, "utf8").matchAll(/^- m(\d+) /gm)].map((m) => Number(m[1])) : [];
    const next = Math.max(0, ...archived, ...this.list.map((f) => Number(f.id.slice(1)))) + 1;
    const fact: Fact = { id: `m${next}`, date: now.toISOString().slice(0, 10), text, quote, ...(input.session ? { session: input.session } : {}) };
    this.list.push(fact);
    this.save();
    return fact;
  }

  forget(id: string, reason: string, now = new Date()): Fact {
    this.load();
    const f = this.find(id);
    if (!f) throw new Error(`no memory with id ${id}`);
    this.list = this.list.filter((x) => x.id !== id);
    this.save(); // save 里会补建目录
    appendFileSync(this.archive, `${Memory.line(f)}  ✗ ${now.toISOString().slice(0, 10)} ${clean(reason)}\n`);
    return f;
  }

  /** 放进 <context> 的那一块 */
  block(): string {
    this.load();
    return this.list.length ? this.list.map((f) => `- ${f.id} [${f.date}] ${f.text}`).join("\n") : "(empty)";
  }

  /** 内容的指纹，用来判断记忆变没变 */
  version(): string { return createHash("sha1").update(this.block()).digest("hex").slice(0, 12); }
}

/** 原话检查：去掉空白后，quote 必须是用户某句话的子串，至少 2 个字 */
export function quoteFound(quote: string, userTexts: string[]): boolean {
  const q = quote.replace(/\s+/g, "");
  if (q.length < 2) return false;
  return userTexts.some((t) => t.replace(/\s+/g, "").includes(q));
}

export interface MemoryToolsInput {
  memory: Memory;
  /** 这个会话里用户说过的话（不含 <context>），包括正在进行的这一轮 */
  userTexts: () => string[];
  sessionId: () => string | undefined;
  /** 工具写入时通知界面 */
  onChange?: (e: MemoryEvent) => void;
}

export type MemoryEvent =
  | { type: "added"; fact: Fact; via: "tool" | "extract" }
  | { type: "forgot"; fact: Fact; reason: string; via: "tool" | "extract" }
  | { type: "rejected"; text: string; quote: string; reason: string; via: "tool" | "extract" };

export function memoryTools({ memory, userTexts, sessionId, onChange }: MemoryToolsInput): ToolDef[] {
  const remember = defineTool({
    name: "remember",
    description: "Save a lasting fact about the user (identity, preference, constraint, recurring person or project) to long-term memory. Use when the user asks you to remember something or states such a fact. `quote` must be the user's exact words that state it. Use `replaces` with a memory id when the new fact updates an old one.",
    parameters: Type.Object({
      fact: Type.String({ description: "One short sentence in the user's language, third person, e.g. 用户对花生过敏" }),
      quote: Type.String({ description: "The shortest exact span of the user's words that states this fact, copied verbatim, e.g. 对花生过敏" }),
      replaces: Type.Optional(Type.String({ description: "id of the memory this updates, e.g. m3" })),
    }),
    run: ({ fact, quote, replaces }) => {
      if (!quoteFound(quote, userTexts())) {
        onChange?.({ type: "rejected", text: fact, quote, reason: "quote not found in user messages", via: "tool" });
        throw new Error(`quote not found verbatim in what the user said: "${quote}"`);
      }
      if (replaces && !memory.find(replaces)) throw new Error(`no memory with id ${replaces}`);
      const f = memory.add({ text: fact, quote, session: sessionId(), replaces });
      onChange?.({ type: "added", fact: f, via: "tool" });
      return `saved as ${f.id}`;
    },
  });
  const forget = defineTool({
    name: "forget",
    description: "Remove a memory that the user says is wrong or no longer true. The memory ids are in the <context> block.",
    parameters: Type.Object({ id: Type.String(), reason: Type.String() }),
    run: ({ id, reason }) => {
      const f = memory.forget(id, reason);
      onChange?.({ type: "forgot", fact: f, reason, via: "tool" });
      return `forgot ${id}`;
    },
  });
  return [{ ...remember, risk: "write" as const }, { ...forget, risk: "destructive" as const }].map((t) => ({ ...t, source: "memory" }));
}

const EXTRACT_SYSTEM = `You maintain a long-term memory about one user. Read the latest exchange and pick facts worth remembering across future conversations.
Save: the user's identity, stable preferences, constraints (health, schedule, budget), recurring people, projects, places, and decisions the user made.
Do NOT save: task progress, one-off requests, anything only the assistant said, guesses or inferences, secrets (passwords, keys, card numbers), or facts already in memory.
Every fact needs "quote": the shortest span of the USER's message that states it, copied character for character (e.g. "对花生过敏", not the whole sentence).
If a new fact contradicts a memory, set "replaces" to that memory's id.
Write "text" as one short sentence in the user's language, third person (e.g. 用户对花生过敏).
Return only JSON: {"facts":[{"text":"...","quote":"...","replaces":"m3"}]} — "replaces" is optional; return {"facts":[]} if nothing qualifies.`;

interface Candidate { text?: unknown; quote?: unknown; replaces?: unknown }

function parseFacts(s: string): Candidate[] {
  const i = s.indexOf("{"), j = s.lastIndexOf("}");
  if (i < 0 || j < i) return [];
  try {
    const v = JSON.parse(s.slice(i, j + 1)) as { facts?: unknown };
    return Array.isArray(v.facts) ? (v.facts as Candidate[]) : [];
  } catch {
    return [];
  }
}

export interface ExtractInput {
  brain: Brain;
  memory: Memory;
  user: string;
  reply: string;
  sessionId?: string;
  signal?: AbortSignal;
}

/** 轮后抽取：一次不带工具的模型调用，候选逐条过原话检查。Langfuse 里是一条 memory trace，下面一个 generation */
export function extractMemories(input: ExtractInput): Promise<MemoryEvent[]> {
  const { brain, memory } = input;
  return inSpan("memory", {
    "langfuse.trace.name": "memory", "langfuse.session.id": input.sessionId, "session.id": input.sessionId,
    "langfuse.observation.type": "span", "langfuse.trace.input": input.user,
  }, async (span) => {
    const prompt = `Current memory:\n${memory.block()}\n\nLatest exchange:\n[user]\n${input.user}\n\n[assistant]\n${input.reply}`;
    const raw = await inSpan("generation", {
      "langfuse.observation.type": "generation", "langfuse.observation.model.name": brain.model.id, "gen_ai.request.model": brain.model.id,
      "langfuse.observation.input": json([{ role: "system", content: EXTRACT_SYSTEM }, { role: "user", content: prompt }]),
    }, async (g) => {
      const s = brain.models.stream(brain.model, { systemPrompt: EXTRACT_SYSTEM, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
        { ...brain.options, signal: input.signal } as never);
      for await (const _ of s) { /* 不需要流式 */ }
      const m = await s.result();
      if (m.stopReason === "error" || m.stopReason === "aborted") throw new Error(`memory extraction failed: ${m.errorMessage ?? m.stopReason}`);
      const text = m.content.filter((c) => c.type === "text").map((c) => c.text).join("");
      g.setAttributes({
        "langfuse.observation.output": text,
        "langfuse.observation.usage_details": JSON.stringify({ input: m.usage.input, input_cached_tokens: m.usage.cacheRead, output: m.usage.output }),
      });
      return text;
    });

    const events: MemoryEvent[] = [];
    // 抽取开始时已经记着的，模型又报一遍就静默跳过（先于原话检查）
    const known = new Set(memory.facts.map((f) => f.text));
    for (const c of parseFacts(raw)) {
      const text = typeof c.text === "string" ? c.text.replace(/\s+/g, " ").trim() : "", quote = typeof c.quote === "string" ? c.quote : "";
      if (known.has(text)) continue;
      const replaces = typeof c.replaces === "string" && memory.find(c.replaces) ? c.replaces : undefined;
      if (!text || !quoteFound(quote, [input.user])) {
        events.push({ type: "rejected", text, quote, reason: "quote not found in user message", via: "extract" });
        continue;
      }
      events.push({ type: "added", fact: memory.add({ text, quote, session: input.sessionId?.replace(/^cli:/, ""), replaces }), via: "extract" });
    }
    span.setAttributes({
      "langfuse.trace.output": json(events), "langfuse.observation.output": json(events),
      "komo.memory.added": events.filter((e) => e.type === "added").length,
      "komo.memory.rejected": events.filter((e) => e.type === "rejected").length,
    });
    return events;
  });
}
