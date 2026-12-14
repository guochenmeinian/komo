/**
 * komo 的核心：会话、工具、记忆、定时任务、权限、收件箱都在这里。命令行（cli.ts）和网页（server.ts）只是两种界面，
 * 它们往 App 里送消息（post）、回答权限确认（answer），再订阅 App 发出的事件（on）来显示。
 *
 *   事件            turn_start → text / tool_start / tool_end / approval → turn_end → memory
 *                   另外有 status（折叠中、整理记忆）、compact、state（会话、模式、任务、记忆变了）
 *   Langfuse        session 是 <channel>:<会话 id>，例如 cli:ab612016、web:ab612016；trace metadata 带 channel
 */
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { compact, compactionSettings, contextTokens, type CompactResult } from "./compact.js";
import { MemoryInjector, stableSystem, stripContext, turnContext, userTextsOf } from "./context.js";
import { runTurn, type TurnUsage } from "./loop.js";
import { filesystemServer, fsRoot, loadMcp } from "./mcp.js";
import { extractMemories, Memory, memoryTools, type Fact, type MemoryEvent } from "./memory.js";
import { brainFromEnv, type Brain } from "./model.js";
import { MODES, Permissions, type Answer, type Mode, type Risk } from "./permission.js";
import { Inbox } from "./runtime.js";
import { Scheduler, scheduleTools, taskMessage, type Due, type Task } from "./schedule.js";
import { dataDir as defaultDataDir, SessionStore, SUMMARY_HEADER, type Session } from "./session.js";
import { bashTool } from "./shell.js";
import { BUILTIN_TOOLS, type ToolDef } from "./tools.js";

export type Channel = "cli" | "web" | "desktop";

export interface Approval { id: string; tool: string; args: unknown; risk: Risk; mode: Mode }

export type AppEvent =
  | { type: "input"; text: string; merged: number }
  | { type: "turn_start"; kind: "user" | "task"; user: string; due?: Due; merged: number }
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_end"; id: string; name: string; args: unknown; ok: boolean; output: string }
  | ({ type: "approval" } & Approval)
  | { type: "approval_done"; id: string; answer: Answer }
  | { type: "turn_end"; steps: number; ms: number; usage: TurnUsage; context: number; contextLimit: number; traceId: string; stop: string; error?: string }
  | { type: "status"; label: string | null }
  | { type: "compact"; result: CompactResult; force: boolean }
  | { type: "error"; message: string }
  | { type: "memory"; event: MemoryEvent }
  | { type: "state" };

/** 网页显示历史用：把会话里的消息摊平成一条条 */
export type HistoryItem =
  | { role: "user" | "task" | "assistant" | "summary"; text: string }
  | { role: "tool"; id: string; name: string; args: unknown; ok: boolean; output: string };

export interface AppOptions {
  brain: Brain;
  root: string;
  channel: Channel;
  mode?: Mode;
  dataDir?: string;
  /** MCP 等外部工具 */
  extraTools?: ToolDef[];
  bash?: ToolDef | null;
  /** 每轮结束后自动抽取记忆，默认开 */
  extract?: boolean;
  timeZone?: string;
  session?: Session;
  draftSessions?: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class App {
  readonly brain: Brain;
  readonly root: string;
  readonly channel: Channel;
  readonly memory: Memory;
  readonly scheduler: Scheduler;
  readonly store: SessionStore;
  readonly perms: Permissions;
  readonly inbox = new Inbox();
  readonly tools: ToolDef[];
  readonly system: string;
  readonly settings;
  readonly extract: boolean;
  readonly hasBash: boolean;
  session: Session;
  /** 正在跑一轮（含折叠和记忆抽取） */
  busy = false;

  private injector: MemoryInjector;
  private listeners = new Set<(e: AppEvent) => void>();
  private pending = new Map<string, { approval: Approval; resolve: (a: Answer) => void }>();
  private approvalSeq = 0;
  private memEvents: MemoryEvent[] = [];
  private currentLine = "";
  private autoCompactOff = false;
  private ticker: NodeJS.Timeout | null = null;
  private readonly draftSessions: boolean;

  constructor(o: AppOptions) {
    this.brain = o.brain;
    this.root = o.root;
    this.channel = o.channel;
    const dir = o.dataDir ?? defaultDataDir();
    this.memory = new Memory(join(dir, "memory"));
    this.scheduler = new Scheduler(join(dir, "tasks.json"));
    this.store = new SessionStore(join(dir, "sessions"));
    this.draftSessions = o.draftSessions ?? false;
    this.session = o.session ?? this.createSession();
    this.injector = new MemoryInjector(this.memory);
    this.extract = o.extract ?? true;
    this.hasBash = !!o.bash;
    this.tools = [
      ...BUILTIN_TOOLS,
      ...(o.bash ? [o.bash] : []),
      ...memoryTools({
        memory: this.memory, userTexts: () => [...userTextsOf(this.session.view().messages), this.currentLine], sessionId: () => this.session.id,
        onChange: (e) => { this.memEvents.push(e); },
      }),
      ...scheduleTools(this.scheduler, o.timeZone, () => this.emit({ type: "state" })),
      ...(o.extraTools ?? []),
    ];
    this.system = stableSystem({ fsRoot: o.root, shell: !!o.bash });
    this.settings = compactionSettings(o.brain);
    this.perms = new Permissions(o.mode ?? "auto", (req) => new Promise<Answer>((resolve) => {
      const approval: Approval = { id: `a${++this.approvalSeq}`, tool: req.tool.name, args: req.args, risk: req.risk, mode: req.mode };
      this.pending.set(approval.id, { approval, resolve });
      this.emit({ type: "approval", ...approval });
    }));
  }

  get sessionKey() { return `${this.channel}:${this.session.id}`; }

  on(fn: (e: AppEvent) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(e: AppEvent) { for (const fn of this.listeners) fn(e); }

  // ── 界面调用的操作 ───────────────────────────────────────────────

  post(text: string) { this.inbox.push({ kind: "user", text, at: Date.now() }); }

  /** 回答权限确认；id 不存在（已经答过）返回 false */
  answer(id: string, a: Answer): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.pending.delete(id);
    p.resolve(a);
    this.emit({ type: "approval_done", id, answer: a });
    return true;
  }

  get pendingApprovals(): Approval[] { return [...this.pending.values()].map((p) => p.approval); }

  setMode(m: Mode) {
    if (!MODES.includes(m)) throw new Error(`没有这个模式：${m}`);
    this.perms.mode = m;
    this.perms.reset();
    this.emit({ type: "state" });
  }

  private switchTo(s: Session) {
    if (this.busy) throw new Error("正在回复，等这一轮结束再换会话");
    this.session = s;
    this.autoCompactOff = false;
    this.injector.reset();
    this.perms.reset();
    this.emit({ type: "state" });
  }
  private createSession() { return this.store.create(this.brain.model.id, { draft: this.draftSessions }); }
  newSession() { this.switchTo(this.createSession()); }
  openSession(id: string) { this.switchTo(this.store.open(id)); }

  trashSession(id: string) {
    if (this.busy || this.inbox.size) throw new Error("等当前消息处理完再删除对话");
    this.store.trash(id);
    if (id === this.session.id) this.switchTo(this.store.latest({ withMessages: this.draftSessions }) ?? this.createSession());
    else this.emit({ type: "state" });
  }

  cancelTask(id: string): Task { const t = this.scheduler.cancel(id); this.emit({ type: "state" }); return t; }

  /** 手动折叠（/compact）；跑一轮时调用会等不到，界面应先判断 busy */
  async compactNow() {
    if (this.busy) throw new Error("正在回复，等这一轮结束再折叠");
    this.busy = true;
    try { await this.runCompact(true); } finally { this.busy = false; this.emit({ type: "state" }); }
  }

  // ── 主循环 ───────────────────────────────────────────────────────

  checkTasks() {
    for (const due of this.scheduler.takeDue()) this.inbox.push({ kind: "task", due, at: Date.now() });
    this.inbox.poke();
  }

  /**
   * 一直取收件箱跑下去，直到输入关了（且 keepAlive 不要求再等）。
   * command：用户消息以 / 开头时先给界面处理，返回 true 表示处理了，"exit" 表示退出。
   * idle：每次要等下一条之前调用（命令行在这里显示提示符）。
   */
  async run(o: { merge: boolean; keepAlive?: () => boolean; command?: (line: string) => Promise<boolean | "exit">; idle?: () => void }) {
    this.checkTasks(); // komo 没开着时错过的任务，开机先补
    this.ticker = setInterval(() => this.checkTasks(), 5000);
    try {
      for (;;) {
        o.idle?.();
        const next = await this.inbox.nextTurn(o.merge, o.keepAlive);
        if (!next) break;
        if (next.kind === "task") { await this.turn(taskMessage(next.due), "task", 1, next.due); continue; }
        const line = next.text.trim();
        this.emit({ type: "input", text: line, merged: next.merged });
        if (!line) continue;
        if (next.merged === 1 && line.startsWith("/") && o.command) {
          const r = await o.command(line);
          if (r === "exit") break;
          if (r) continue;
        }
        await this.turn(line, "user", next.merged);
      }
    } finally {
      if (this.ticker) clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private async runCompact(force: boolean) {
    this.emit({ type: "status", label: "折叠中" });
    try {
      const r = await compact({ brain: this.brain, session: this.session, settings: this.settings, sessionId: this.sessionKey, force });
      if (r.status === "skipped" && r.reason === "summary not smaller") this.autoCompactOff = true;
      if (r.status === "done") this.injector.reset(); // 摘要里不一定有记忆，下一轮重新放
      this.emit({ type: "status", label: null });
      this.emit({ type: "compact", result: r, force });
    } catch (e) {
      this.emit({ type: "status", label: null });
      this.emit({ type: "error", message: `折叠失败：${errText(e)}` });
    }
  }

  /** 跑一轮：用户消息和定时任务都走这里 */
  async turn(user: string, kind: "user" | "task", merged: number, due?: Due) {
    this.busy = true;
    try {
      this.emit({ type: "turn_start", kind, user, due, merged });
      if (!this.autoCompactOff) await this.runCompact(false);
      const history = this.session.view().messages;
      this.currentLine = kind === "user" ? user : "";
      this.memEvents = [];
      const args = new Map<string, unknown>(); // tool_end 不带参数，从 tool_start 记下来
      const t0 = Date.now();
      const r = await runTurn({
        brain: this.brain, system: this.system, history, user, tools: this.tools, sessionId: this.sessionKey,
        context: turnContext({ now: new Date(), memory: this.injector.next() }),
        permit: (tool, a) => this.perms.check(tool, a),
        metadata: { mode: this.perms.mode, trigger: kind, channel: this.channel, ...(due ? { task: due.task.id } : {}) },
        tags: kind === "task" ? ["schedule"] : undefined,
        onEvent: (e) => {
          if (e.type === "tool_start") args.set(e.id, e.args);
          this.emit(e.type === "tool_end" ? { ...e, args: args.get(e.id) } : e);
        },
      });
      this.session.appendMessages(r.messages.slice(history.length));
      this.emit({
        type: "turn_end", steps: r.steps, ms: Date.now() - t0, usage: r.usage, traceId: r.traceId, stop: r.stop, error: r.error,
        context: contextTokens(this.session.view()), contextLimit: this.settings.triggerTokens,
      });
      // 轮后抽取：定时任务那一轮没有用户的话；这一轮已经用工具记过东西也跳过，免得重复
      if (kind === "user" && this.extract && !r.error && !this.memEvents.some((e) => e.via === "tool" && e.type !== "rejected")) {
        this.emit({ type: "status", label: "整理记忆" });
        try {
          this.memEvents.push(...await extractMemories({ brain: this.brain, memory: this.memory, user, reply: r.reply, sessionId: this.sessionKey }));
        } catch (e) {
          this.emit({ type: "error", message: `记忆抽取失败：${errText(e)}` });
        }
        this.emit({ type: "status", label: null });
      }
      for (const event of this.memEvents) this.emit({ type: "memory", event });
    } finally {
      this.busy = false;
      this.emit({ type: "state" });
    }
  }

  // ── 给界面看的 ───────────────────────────────────────────────────

  /** 左侧会话列表：每个会话的第一句话当标题（参考 OpenManus 网页的历史任务栏） */
  sessionList(limit = 30): { id: string; mtime: number; title: string; messages: number }[] {
    const sessions: ReturnType<App["sessionList"]> = [];
    for (const { id, mtime } of this.store.list()) {
      if (sessions.length >= limit) break;
      let title = "", messages = 0;
      try {
        const s = id === this.session.id ? this.session : this.store.open(id);
        messages = s.messageCount;
        if (this.draftSessions && !messages) continue;
        for (const e of s.entries) {
          if (e.type !== "message" || e.message.role !== "user") continue;
          const c = e.message.content;
          const t = stripContext(typeof c === "string" ? c : c.map((x) => (x.type === "text" ? x.text : "")).join(" "))
            .replace(/^\[now: [^\]\n]*\]\s*/, "").trim(); // v1 时的旧格式：[now: 2026-12-14 周一 16:31 Asia/Shanghai]
          if (t && !t.startsWith("[scheduled task ") && !t.startsWith(SUMMARY_HEADER)) { title = t.split("\n")[0].slice(0, 40); break; }
        }
      } catch { /* 坏掉的会话文件只显示 id */ }
      sessions.push({ id, mtime: mtime.getTime(), title, messages });
    }
    return sessions;
  }

  get facts(): readonly Fact[] { this.memory.load(); return this.memory.facts; }

  /** 当前会话摊平成显示用的条目：折叠过的先放摘要 */
  history(): HistoryItem[] {
    const out: HistoryItem[] = [];
    const results = new Map<string, { ok: boolean; output: string }>();
    const msgs: Message[] = this.session.view().messages;
    for (const m of msgs) {
      if (m.role === "toolResult") results.set(m.toolCallId, { ok: !m.isError, output: m.content.map((c) => (c.type === "text" ? c.text : "")).join("") });
    }
    for (const m of msgs) {
      if (m.role === "user") {
        const text = stripContext(typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
        if (text.startsWith(SUMMARY_HEADER)) out.push({ role: "summary", text: text.slice(SUMMARY_HEADER.length).trim() });
        else out.push({ role: text.startsWith("[scheduled task ") ? "task" : "user", text });
      } else if (m.role === "assistant") {
        for (const c of m.content) {
          if (c.type === "text" && c.text.trim()) out.push({ role: "assistant", text: c.text });
          if (c.type === "toolCall") out.push({ role: "tool", id: c.id, name: c.name, args: c.arguments, ...(results.get(c.id) ?? { ok: false, output: "(没有结果)" }) });
        }
      }
    }
    return out;
  }
}

/** 按环境变量装好一个 App：模型、文件 MCP、沙盒 bash。命令行和网页共用 */
export async function appFromEnv(channel: Channel, o: { mode?: string; draftSessions?: boolean; session?: (store: SessionStore) => Session | undefined } = {}) {
  const brain = brainFromEnv();
  const root = fsRoot();
  const mcp = await loadMcp([filesystemServer(root)]);
  const store = new SessionStore();
  const mode = (MODES as string[]).includes(o.mode ?? "") ? (o.mode as Mode) : "auto";
  const app = new App({
    brain, root, channel, mode, extraTools: mcp.tools, bash: bashTool(root),
    extract: process.env.KOMO_MEMORY_EXTRACT !== "0", session: o.session?.(store), draftSessions: o.draftSessions,
  });
  return { app, mcp };
}
