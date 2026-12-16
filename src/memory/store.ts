/**
 * 记忆，照 OpenMausBot 的文件布局，人能直接读和改：
 *
 *   data/memory/MEMORY.md        每个会话都放进上下文的核心笔记
 *     - 2026-12-15 · from a5e6bb8b · 用户叫阿明
 *     - 2026-12-15 · from a5e6bb8b · 用户周五下午有考试 · until 2026-12-19
 *   data/memory/<topic>.md       按主题分的笔记（food、asha、komo…），用户的话提到它时才召回
 *   data/memory/archive.md       MEMORY.md 超过 200 行 / 24 KB 时最老的挪到这里，session_search 还能找到
 *   data/memory/log/2026-12-15.md  memory_log 写的流水，从不放进上下文
 *
 * 写入两条路：memory_update 工具（模型在对话里调用），和每轮结束后的抽取（capture.ts，单独一次模型调用；
 * 每条都要带用户原话作证据，在用户这一轮的话里逐字找不到就不记）。
 * 读：MEMORY.md 和主题笔记变了才放进 <context>（主题笔记超过 4000 字就只放目录）；主题笔记、归档、日志、别的会话按这条消息的词召回。
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export interface Fact { id: string; date: string; text: string; session?: string; until?: string; topic?: string; quote?: string }


/** 搜得到的一段：记忆文件里的一行，或者别的会话里的一条消息 */
export interface Doc { source: string; id: string; text: string; at?: number }

export type MemoryEvent =
  | { type: "added"; fact: Fact; via: "tool" | "extract" }
  | { type: "forgot"; fact: Fact; reason: string; via: "tool" | "extract" }
  | { type: "rejected"; text: string; quote: string; reason: string; via: "tool" | "extract" };

const ENTRY = /^- (\d{4}-\d{2}-\d{2}) · (?:from ([^·]+?) · )?(.+?)(?: · until (\d{4}-\d{2}-\d{2}))?$/;
const TOPIC_INLINE_CHARS = 4000;
const MAX_LINES = 200, MAX_BYTES = 24_000, TEXT_MAX = 1000;
const clean = (s: string) => s.replace(/\s+/g, " ").replace(/ · /g, ", ").trim().slice(0, TEXT_MAX);
export const today = (now = new Date()) => now.toISOString().slice(0, 10);
const TOPIC = /^[a-z0-9一-鿿][a-z0-9一-鿿_-]{0,39}$/;
const FRONT = /^---\n[\s\S]*?\n---\n?/;

export interface TopicMeta { title?: string; description?: string; aliases?: string[] }

function parseTopic(text: string): TopicMeta {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!m) return {};
  const get = (k: string) => new RegExp(`^${k}:[ \\t]*(.*)$`, "m").exec(m[1])?.[1]?.trim() || undefined;
  return { title: get("title"), description: get("description"), aliases: (get("aliases") ?? "").replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean) };
}

export class Memory {
  readonly file: string;
  readonly archive: string;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "MEMORY.md");
    this.archive = join(dir, "archive.md");
    const old = this.read(this.file);
    if (/^- m\d+ \[/m.test(old)) {
      writeFileSync(this.file, old.replace(/^- m\d+ \[(\d{4}-\d{2}-\d{2})\] (.+?) ← ".*?"(?: \((\w+)\))?$/gm, (_l, date: string, text: string, from?: string) => `- ${date}${from ? ` · from ${from}` : ""} · ${text}`));
    }
  }

  private read(file: string) { return existsSync(file) ? readFileSync(file, "utf8") : ""; }
  private lines() { return this.read(this.file).trimEnd().split("\n"); }

  private write(lines: string[]) {
    mkdirSync(this.dir, { recursive: true });
    const body = lines.join("\n").trim();
    writeFileSync(this.file, body.startsWith("# ") ? `${body}\n` : `# komo memory\n\n${body}\n`);
  }

  /** MEMORY.md 里还有效的条目（until 过了的不算） */
  get facts(): Fact[] {
    const now = today();
    return this.lines().map((l) => ENTRY.exec(l.trim())).filter((m): m is RegExpExecArray => m !== null && (!m[4] || m[4] >= now))
      .map((m, i) => ({ id: `m${i + 1}`, date: m[1], text: m[3], ...(m[2] && { session: m[2] }), ...(m[4] && { until: m[4] }) }));
  }

  /** 给界面看的全部：核心笔记，再加各主题笔记里还有效的条目（带 topic） */
  get all(): Fact[] {
    const now = today();
    const filed = this.topics().flatMap((t) => t.body.split("\n").map((l) => ENTRY.exec(l.trim())).filter((m): m is RegExpExecArray => m !== null && (!m[4] || m[4] >= now))
      .map((m) => ({ id: t.name, date: m[1], text: m[3], topic: t.meta.title ?? t.name, ...(m[2] && { session: m[2] }), ...(m[4] && { until: m[4] }) })));
    return [...this.facts, ...filed];
  }

  topics(): { name: string; meta: TopicMeta; body: string }[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".md") && f !== "MEMORY.md" && f !== "archive.md")
      .map((f) => { const text = this.read(join(this.dir, f)); return { name: f.slice(0, -3), meta: parseTopic(text), body: text.replace(FRONT, "").trim() }; });
  }

  private entry(text: string, session?: string, until?: string, now = new Date()) {
    return `- ${today(now)}${session ? ` · from ${session}` : ""} · ${clean(text)}${until ? ` · until ${until}` : ""}`;
  }

  private known(text: string) {
    const t = clean(text);
    return this.lines().some((l) => ENTRY.exec(l.trim())?.[3] === t) || this.topics().some((x) => x.body.split("\n").some((l) => ENTRY.exec(l.trim())?.[3] === t));
  }

  /** 加一条；topic 给了就写进那个主题文件。已经记着的返回 null */
  append(text: string, o: { session?: string; until?: string; topic?: string; meta?: TopicMeta } = {}, now = new Date()): Fact | null {
    if (!clean(text)) throw new Error("text is empty");
    if (o.until && !/^\d{4}-\d{2}-\d{2}$/.test(o.until)) throw new Error("until must be YYYY-MM-DD");
    if (this.known(text)) return null;
    const line = this.entry(text, o.session, o.until, now);
    const topic = o.topic?.toLowerCase().trim().replace(/\s+/g, "-");
    if (topic && TOPIC.test(topic)) {
      const file = join(this.dir, `${topic}.md`);
      const old = this.read(file);
      const given = Object.fromEntries(Object.entries(o.meta ?? {}).filter(([, v]) => v && (!Array.isArray(v) || v.length)));
      const meta: TopicMeta = { ...parseTopic(old), ...given };
      const head = `---\ntitle: ${meta.title ?? topic}\ndescription: ${meta.description ?? ""}\naliases: [${(meta.aliases ?? []).join(", ")}]\n---\n`;
      const body = old.replace(FRONT, "").trim();
      writeFileSync(file, `${head}${body ? `${body}\n` : ""}${line}\n`);
      return { id: topic, date: today(now), text: clean(text), topic, ...(o.session && { session: o.session }) };
    }
    this.write([...this.lines(), line]);
    this.overflow();
    return this.facts.find((f) => f.text === clean(text)) ?? { id: "-", date: today(now), text: clean(text) };
  }

  /** 唯一包含 oldText 的那条（MEMORY.md 里） */
  private locate(oldText: string): number {
    const hits = this.lines().map((l, i) => (ENTRY.test(l.trim()) && l.includes(oldText.trim()) ? i : -1)).filter((i) => i >= 0);
    if (!hits.length) throw new Error(`no memory entry contains "${oldText}"`);
    if (hits.length > 1) throw new Error(`"${oldText}" matches ${hits.length} entries; quote more of the one you mean`);
    return hits[0];
  }

  replace(oldText: string, text: string): Fact {
    const lines = this.lines(), i = this.locate(oldText);
    lines[i] = lines[i].replace(oldText.trim(), clean(text));
    this.write(lines);
    return factAt(lines[i]);
  }

  /** 旧的挪进归档并注明被什么取代，新的加在末尾 */
  supersede(oldText: string, text: string, o: { session?: string; until?: string } = {}, now = new Date()): { old: Fact; fact: Fact | null } {
    const lines = this.lines(), i = this.locate(oldText);
    const old = factAt(lines[i]);
    appendFileSync(this.archive, `${lines[i].trim()} · superseded ${today(now)} by: ${clean(text)}\n`);
    lines.splice(i, 1);
    this.write(lines);
    return { old, fact: this.append(text, o, now) };
  }

  remove(oldText: string): Fact {
    const lines = this.lines(), i = this.locate(oldText);
    const old = factAt(lines[i]);
    lines.splice(i, 1);
    this.write(lines);
    return old;
  }

  /** 彻底忘掉：MEMORY.md、主题、归档里提到这几个词的条目都删掉，不留底 */
  forget(words: string): Fact[] {
    const w = words.trim();
    if (w.length < 2) throw new Error("say what to forget in a few words");
    const gone: Fact[] = [];
    const strip = (file: string) => {
      if (!existsSync(file)) return;
      const lines = this.read(file).split("\n");
      const keep = lines.filter((l) => {
        const hit = ENTRY.test(l.trim()) && l.includes(w);
        if (hit) gone.push(factAt(l));
        return !hit;
      });
      if (keep.length !== lines.length) writeFileSync(file, keep.join("\n"));
    };
    strip(this.file);
    strip(this.archive);
    for (const t of this.topics()) strip(join(this.dir, `${t.name}.md`));
    return gone;
  }

  log(text: string, session?: string, now = new Date()) {
    const dir = join(this.dir, "log");
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, `${today(now)}.md`), `- ${today(now)} ${now.toISOString().slice(11, 16)}Z${session ? ` · ${session}` : ""} · ${clean(text)}\n`);
  }

  /** 超出能放进上下文的大小时，最老的条目挪去 archive.md */
  private overflow() {
    const lines = this.lines();
    const moved: string[] = [];
    while (lines.filter((l) => ENTRY.test(l.trim())).length > MAX_LINES || Buffer.byteLength(lines.join("\n")) > MAX_BYTES) {
      const i = lines.findIndex((l) => ENTRY.test(l.trim()));
      if (i < 0) break;
      moved.push(lines.splice(i, 1)[0].trim());
    }
    if (!moved.length) return;
    appendFileSync(this.archive, moved.map((l) => `${l}\n`).join(""));
    this.write(lines);
  }

  /**
   * 放进 <context> 的那一块：核心笔记 + 主题笔记。主题笔记不多时整条放进去：按词召回认不出近义词，
   * 例如记着「对花生过敏」，问「有什么忌口」一个词都对不上。超过 TOPIC_INLINE_CHARS 才退回只放主题目录。
   */
  block(): string {
    const facts = this.facts.map((f) => `- ${f.date} · ${f.text}${f.until ? ` (until ${f.until})` : ""}`);
    const filed = this.all.filter((f) => f.topic).map((f) => `- ${f.date} · ${f.id} · ${f.text}${f.until ? ` (until ${f.until})` : ""}`).join("\n");
    if (filed && filed.length <= TOPIC_INLINE_CHARS) return [facts.length ? facts.join("\n") : "(no core notes)", "topic notes (complete):", filed].join("\n");
    const topics = this.topics().slice(0, 40).map((t) => `- ${t.name}: ${t.meta.title ?? t.name}${t.meta.description ? ` — ${t.meta.description}` : ""}`);
    return [facts.length ? facts.join("\n") : "(empty)", ...(topics.length ? ["topic notes (not loaded; when a request touches one of these topics, look it up with session_search before you answer):", topics.join("\n").slice(0, 2000)] : [])].join("\n");
  }

  version(): string { return createHash("sha1").update(this.block()).digest("hex").slice(0, 12); }

  /** 召回和 session_search 搜的记忆文档：主题条目、归档、日志，一行一条 */
  documents(): Doc[] {
    const docs: Doc[] = [];
    const add = (source: string, text: string) => text.split("\n").forEach((l, i) => {
      if (l.startsWith("- ")) docs.push({ source, id: String(i), text: l.slice(2), at: Date.parse(l.slice(2, 12)) || undefined });
    });
    for (const t of this.topics()) add(`memory/${t.name}.md`, t.body);
    add("memory/archive.md", this.read(this.archive));
    const logDir = join(this.dir, "log");
    if (existsSync(logDir)) for (const f of readdirSync(logDir)) add(`memory/log/${f}`, this.read(join(logDir, f)));
    return docs;
  }
}

function factAt(line: string): Fact {
  const m = ENTRY.exec(line.trim());
  return { id: "-", date: m?.[1] ?? "", text: m?.[3] ?? line.trim() };
}
