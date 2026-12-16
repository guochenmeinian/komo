/**
 * komo 的核心：会话、工具、记忆、定时任务、权限、收件箱都在这里。命令行（cli.ts）和网页（server.ts）只是两种界面，
 * 它们往 App 里送消息（post）、回答权限确认（answer），再订阅 App 发出的事件（on）来显示。
 *
 *   事件            turn_start → text / tool_start / tool_end / approval → turn_end → memory
 *                   另外有 status（折叠中、整理记忆）、compact、state（会话、模式、任务、记忆变了）
 *   Langfuse        session 是 <channel>:<会话 id>，例如 cli:ab612016、web:ab612016；trace metadata 带 channel
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import { admit, type AdmissionDecision, type FollowUp } from "./admission.js";
import { AgentsHost, type AgentsTurn } from "./agents/host.js";
import { compact, compactionSettings, contextTokens, type CompactResult } from "./compact.js";
import { Coordinator, Refusal } from "./coordinator.js";
import { joinParts, MemoryInjector, nowLine, systemParts, stripContext, turnContext, userTextsOf, type PromptPart } from "./context.js";
import { hiddenTools, listedTools } from "./agents/bridge.js";
import { driverOf, ENGINE_LABELS, engineId, type EngineId } from "./engine-id.js";
import type { EngineChoice, EngineModel, ProviderAdapter, ProviderInstance, RuntimeEvent, TurnUsage } from "./engines/contract.js";
import { createEngines, type EnginePaths } from "./engines/index.js";
import { piDriver } from "./engines/pi.js";
import { deferred } from "./engines/transport.js";
import { TurnFold } from "./fold.js";
import { configuredMcpServers } from "./mcp-config.js";
import { fsRoot, loadMcp } from "./mcp.js";
import { conversationDocs, extractMemories, Memory, memoryTools, recall, type CaptureTurn, type Conversation, type Fact, type MemoryEvent } from "./memory.js";

const CAPTURE_QUIET_MS = Number(process.env.KOMO_CAPTURE_QUIET_MS) || 120_000;
const CAPTURE_BATCH_SIZE = 6;
import { brainFromEnv, type Brain } from "./model.js";
import { MODES, Permissions, type Answer, type Mode, type Risk } from "./permission.js";
import { TurnStore, type Claim, type Origin } from "./turn-store.js";
import { Inbox } from "./runtime.js";
import { Scheduler, scheduleTools, taskMessage, waitMessage, webhookServer, type Due, type Task, type Wait } from "./schedule.js";
import { dataDir as defaultDataDir, SessionStore, SUMMARY_HEADER, type Session } from "./session.js";
import { bashTool, sandboxAvailable } from "./shell.js";
import { validateWorkspace } from "./workspace.js";
import { workspaceTools } from "./workspace-tools.js";
import { searchProvider, webTools } from "./web-tools.js";
import { BUILTIN_TOOLS, defineTool, toTool, type ToolDef } from "./tools.js";
import { Type } from "@earendil-works/pi-ai";

export type Channel = "cli" | "web" | "desktop";

const mcpId = (t: ToolDef) => `${t.source}/${t.name}`;

export interface Approval { id: string; tool: string; args: unknown; risk: Risk; mode: Mode; itemId?: string; once?: boolean }

export type AppEvent = { turnId?: string; sessionId?: string } & (
  | { type: "input"; text: string; merged: number }
  | { type: "turn_start"; kind: "user" | "task"; user: string; due?: Due; merged: number; note?: string }
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_running"; id: string }
  | { type: "tool_end"; id: string; name: string; args: unknown; ok: boolean; output: string }
  | ({ type: "approval" } & Approval)
  | { type: "approval_done"; id: string; answer: Answer }
  | { type: "turn_end"; steps: number; ms: number; usage: TurnUsage; context: number; contextLimit: number; traceId: string; stop: string; error?: string }
  | { type: "status"; label: string | null }
  | { type: "compact"; result: CompactResult; force: boolean }
  | { type: "error"; message: string }
  | { type: "memory"; event: MemoryEvent }
  | { type: "state" });

/** 网页显示历史用：把会话里的消息摊平成一条条 */
export type HistoryItem =
  | { role: "user" | "task" | "assistant" | "summary"; text: string; timestamp?: number }
  | { role: "tool"; id: string; name: string; args: unknown; ok: boolean; output: string };

/** 一个 Pi 实例接的模型：默认用 brain，会话另选了模型就用 brainFor */
export interface PiProvider {
  label?: string;
  brain: Brain;
  brainFor?: (model: string) => Brain;
  listModels?: () => Promise<EngineModel[]>;
}

export interface AppOptions {
  brain?: Brain;
  /** 外部引擎；Pi 按 brain 自己建，测试可以直接给一个 */
  engines?: Partial<Record<EngineId, ProviderInstance>>;
  defaultEngine?: EngineId;
  root: string;
  channel: Channel;
  mode?: Mode;
  dataDir?: string;
  /** MCP 等外部工具，经 agents 服务挂给每个引擎 */
  extraTools?: ToolDef[];
  /** 给 Pi 的 bash（需要 macOS sandbox-exec） */
  shell?: boolean;
  /** 新会话的工作目录（对应 OpenMausBot bot 的 working folder）；null 表示每个会话用自己的目录；不给就是 root */
  workspace?: string | null;
  /** 测试用：额外给 Pi 的工具 */
  piTools?: ToolDef[];
  /** 每轮结束后自动抽取记忆，默认开 */
  extract?: boolean;
  timeZone?: string;
  session?: Session;
  draftSessions?: boolean;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const HOOK_PORT = Number(process.env.KOMO_HOOK_PORT) || 7787;

const waitDue = (w: Wait, met: boolean): Due => ({
  late: 0, message: waitMessage(w, met),
  task: { id: w.id, name: w.label, prompt: w.label, when: "schedule", enabled: true, next: null, created: w.created, runs: 0, fires: [{ at: new Date().toISOString(), late: 0 }], ...(w.target && { target: w.target }) },
});
type Completed = Extract<RuntimeEvent, { type: "turn.completed" }>;

export class App {
  /** 每个 Pi 实例接的模型；桌面版在设置里改了会换（setPi） */
  private readonly pis = new Map<EngineId, PiProvider>();
  readonly engines: Partial<Record<EngineId, ProviderInstance>>;
  readonly agents: AgentsHost;
  readonly defaultEngine: EngineId;
  readonly root: string;
  readonly channel: Channel;
  readonly memory: Memory;
  readonly scheduler: Scheduler;
  readonly store: SessionStore;
  private readonly defaultPermissions: Permissions;
  private readonly sessionPermissions = new WeakMap<Session, Permissions>();
  private readonly defaultMode: Mode;
  private scoped = false;
  readonly inbox = new Inbox();
  readonly turns?: TurnStore;
  /** 委派树和预算；只有持久队列（桌面、网页）才有 */
  readonly coordinator?: Coordinator;
  private readonly sessions = new Map<string, Session>();
  private active?: Claim;
  private stopping = false;
  get activeTurnId() { return this.active?.turnId; }
  private agentsTools: ToolDef[] = [];
  private baseTools: ToolDef[];
  private readonly piExtra: ToolDef[];
  readonly dataDir: string;
  /** 新会话默认的工作目录；undefined 时每个会话用 <数据目录>/workspaces/<会话> */
  defaultWorkspace?: string;
  readonly extract: boolean;
  readonly hasBash: boolean;
  session: Session;
  /** 正在跑一轮（含折叠和记忆抽取） */
  busy = false;

  private injector: MemoryInjector;
  private listeners = new Set<(e: AppEvent) => void>();
  private pending = new Map<string, { approval: Approval; resolve: (a: Answer) => void }>();
  private memEvents: MemoryEvent[] = [];
  /** 每个会话按先后顺序排队。满一批就可以整理，剩下的等聊天暂停。 */
  private captureQueue = new Map<string, { turns: CaptureTurn[]; last: number }>();
  private capturing?: string;
  private captureResults = new Map<string, "empty" | "failed">();
  private autoCompactOff = false;
  private ticker: NodeJS.Timeout | null = null;
  private ticks = 0;
  private readonly draftSessions: boolean;
  private activeAbort?: AbortController;
  /** 正在跑的这一轮在 agents 服务里的编号，和它所在委派树的根 */
  private liveTurnId?: string;
  private liveRoot?: string;
  /** 一次性延时任务从消息入队算起，包括排队、模型响应和审批时间。 */
  private messageTime?: number;
  /** 正在跑的、能接插话的这一轮；steers 是还没有结果的插话 */
  private live?: { adapter: ProviderAdapter; sessionId: string; claim: Claim; engineTurn: string; steers: Set<Promise<void>> };

  constructor(o: AppOptions) {
    this.engines = { ...o.engines };
    if (o.brain) {
      this.pis.set("pi", { brain: o.brain });
      this.engines.pi ??= this.piInstance("pi", { brain: o.brain });
    }
    this.agents = new AgentsHost({
      tools: (turn) => this.sharedTools(this.getSession(turn.sessionId), turn),
      permit: async (turn, tool, args, itemId) => {
        const result = await this.permsOf(this.getSession(turn.sessionId)).check(tool, args, itemId, turn.mode);
        if (result.allowed && itemId && this.liveTurnId === turn.turnId) this.emit({ type: "tool_running", id: itemId });
        return result;
      },
    });
    this.defaultEngine = o.defaultEngine ?? "pi";
    this.root = o.root;
    this.channel = o.channel;
    const dir = this.dataDir = o.dataDir ?? defaultDataDir();
    this.defaultWorkspace = o.workspace === null ? undefined : o.workspace ?? o.root;
    this.piExtra = o.piTools ?? [];
    this.memory = new Memory(join(dir, "memory"));
    this.scheduler = new Scheduler(join(dir, "tasks.json"), o.timeZone);
    this.store = new SessionStore(join(dir, "sessions"));
    this.draftSessions = o.draftSessions ?? false;
    if (this.channel !== "cli") {
      this.turns = new TurnStore(join(dir, "runtime.sqlite"), this.root, this.channel);
      this.coordinator = new Coordinator(this.turns.database);
    }
    this.scoped = !!this.turns;
    this.session = o.session ?? this.createSession();
    this.sessions.set(this.session.id, this.session);
    this.injector = new MemoryInjector(this.memory);
    this.extract = o.extract ?? true;
    this.hasBash = !!o.shell;
    this.baseTools = [
      ...BUILTIN_TOOLS,
      ...memoryTools({
        memory: this.memory, sessionId: () => this.session.id, conversations: () => this.conversations(),
        onChange: (e) => { this.memEvents.push(e); },
      }),
      ...scheduleTools({
        scheduler: this.scheduler, messageTime: () => this.messageTime, onChange: () => this.emit({ type: "state" }), runNow: (d) => this.deliver(d),
        target: this.turns ? () => ({ sessionId: this.session.id, root: this.root, channel: this.channel, mode: this.perms.effectiveMode(this.active?.mode) }) : undefined,
        hookUrl: (t) => `http://127.0.0.1:${HOOK_PORT}/hooks/${t.id}/${t.secret}`,
      }),
    ];
    this.setTools(o.extraTools ?? []);
    this.defaultMode = o.mode ?? "auto";
    this.defaultPermissions = this.createPermissions();
  }

  private createPermissions() {
    return new Permissions(this.defaultMode, (req) => this.requestApproval({ tool: req.tool, args: req.args, risk: req.risk, mode: req.mode, itemId: req.itemId }));
  }

  private requestApproval(details: Omit<Approval, "id">) {
    const approval: Approval = { ...details, id: randomUUID() };
    return new Promise<Answer>((resolve) => {
      this.pending.set(approval.id, { approval, resolve });
      this.emit({ type: "approval", ...approval });
    });
  }

  get perms() { return this.permsOf(this.session); }

  private permsOf(session: Session) { return this.scoped ? this.permissionsFor(session) : this.defaultPermissions; }

  permissionsFor(session: Session) {
    let permissions = this.sessionPermissions.get(session);
    if (!permissions) {
      permissions = this.createPermissions();
      this.sessionPermissions.set(session, permissions);
    }
    return permissions;
  }

  get sessionKey() { return `${this.channel}:${this.session.id}`; }

  private piInstance(id: EngineId, p: PiProvider) {
    return piDriver.create({
      id, label: p.label, listModels: p.listModels, tools: (input) => this.piToolsFor(input.cwd),
      brainFor: (model) => model && p.brainFor && model !== p.brain.model.id ? p.brainFor(model) : p.brain,
    });
  }

  /** 后台用的模型（整理记忆）：默认的 Pi，没设就用第一家配好的 API */
  get brain(): Brain | undefined { return (this.pis.get("pi") ?? this.pis.values().next().value)?.brain; }

  /** 这个会话现在用的 Pi 模型；会话不在 Pi 上就是 undefined */
  brainOf(session = this.session): Brain | undefined {
    const engine = this.engineFor(session);
    const p = this.pis.get(engine);
    const model = this.choiceOf(engine, session).model;
    return p && model && p.brainFor && model !== p.brain.model.id ? p.brainFor(model) : p?.brain;
  }

  settingsOf(session = this.session) { return compactionSettings(this.brainOf(session) ?? this.brain); }

  labelOf(engine: EngineId) { return this.engines[engine]?.displayName ?? ENGINE_LABELS[driverOf(engine) ?? "pi"]; }

  /** 换掉一个引擎实例；旧的停掉，模型列表重新读 */
  setInstance(id: EngineId, instance: ProviderInstance | undefined) {
    void this.engines[id]?.dispose();
    if (instance) this.engines[id] = instance;
    else delete this.engines[id];
    this.modelLists.delete(id);
  }

  /** 这个引擎正在跑一轮，或者有消息排着队等它 */
  engineBusy(id: EngineId) {
    return (this.busy && (this.active?.engine ?? this.engineFor()) === id) || !!this.turns?.pending().some((row) => row.engine === id);
  }

  /** 换一个 Pi 实例接的模型；传 undefined 表示没配置，这个引擎跟着下线 */
  setPi(id: EngineId, provider: PiProvider | undefined) {
    if (provider) this.pis.set(id, provider);
    else this.pis.delete(id);
    this.setInstance(id, provider && this.piInstance(id, provider));
    this.autoCompactOff = false;
    this.emit({ type: "state" });
  }

  /** 换外部工具（MCP）；下一轮开始生效，正在跑的一轮用的还是旧的 */
  setExtraTools(tools: ToolDef[]) {
    this.setTools(tools);
    this.emit({ type: "state" });
  }

  private setTools(extra: ToolDef[]) {
    this.agentsTools = [...this.baseTools, ...extra];
  }

  /** Pi 自己的工具：按会话工作目录生成的文件工具、沙盒 bash、联网。其余的由 agents 服务挂给每个引擎 */
  private piToolsFor(cwd: string): ToolDef[] {
    const ws = { cwd, dataDir: this.dataDir };
    const bash = this.hasBash ? bashTool(ws) : null;
    return [...workspaceTools(ws), ...(bash ? [bash] : []), ...webTools(), ...this.piExtra];
  }

  /** 全局连接只决定上限。在进入工具桥之前过滤，列出、搜索和调用共用这份清单。 */
  private selectedTools(session: Session) {
    const selection = session.mcpSelection;
    if (selection === null) return this.agentsTools;
    const allowed = new Set(selection);
    return this.agentsTools.filter((t) => !t.source?.startsWith("mcp:") || allowed.has(mcpId(t)));
  }

  private sharedTools(session: Session, turn?: AgentsTurn) {
    const tools = this.selectedTools(session);
    return this.coordinator ? [...tools, this.delegateTool(turn)] : tools;
  }

  /** 界面可以列出所有已连接的应用，包括在这段对话里关掉的工具。 */
  mcpCatalog(session: Session) {
    const selected = new Set(this.selectedTools(session));
    return this.agentsTools.filter((t) => t.source?.startsWith("mcp:")).map((t) => ({
      source: t.source!, name: t.name, description: t.description, enabled: selected.has(t),
    }));
  }

  setSessionTools(change: unknown, session: Session) {
    if (this.hasPending(session)) throw new Error("等这段对话回复完再调整工具");
    let next: string[] | null;
    if (change === "follow") next = null;
    else if (change === "none") next = [];
    else {
      const { source, name, enabled } = (change ?? {}) as Record<string, unknown>;
      if (typeof source !== "string" || !source.startsWith("mcp:") || typeof enabled !== "boolean") throw new Error("无效的工具选择");
      const connected = this.agentsTools.filter((t) => t.source?.startsWith("mcp:"));
      const matching = connected.filter((t) => t.source === source && (name === undefined || name === t.name));
      if (!matching.length) throw new Error("应用或工具已断开，请重新连接");
      const selected = new Set(session.mcpSelection ?? connected.map(mcpId));
      for (const tool of matching) {
        if (enabled) selected.add(mcpId(tool));
        else selected.delete(mcpId(tool));
      }
      next = [...selected].sort();
    }
    session.setMcpSelection(next);
    this.agents.resetLease(session.id);
    this.refresh();
  }

  /** 直接列给模型的定义和可以按需查找的工具分开统计。原生引擎自己的工具不在这里。 */
  toolView(session: Session) {
    const native = driverOf(this.engineFor(session)) === "pi" ? this.piToolsFor(this.workspaceOf(session)) : [];
    const shared = this.sharedTools(session);
    return { available: [...native, ...shared], listed: [...native, ...listedTools(shared)] };
  }

  get tools(): ToolDef[] { return this.toolView(this.session).available; }

  systemParts(session: Session, engine = this.engineFor(session)): PromptPart[] {
    const pi = driverOf(engine) === "pi";
    return systemParts({
      workspace: this.workspaceOf(session), otherFiles: join(this.dataDir, "workspaces"), shell: pi && this.hasBash, search: pi ? !!searchProvider() : "native",
      bridged: hiddenTools(this.selectedTools(session)).length > 0,
    });
  }

  systemFor(session: Session, engine = this.engineFor(session)) { return joinParts(this.systemParts(session, engine)); }

  /** 界面的「模型看到的内容」：系统提示词各节（不变），和每轮放在消息前面的 <context>（会变） */
  promptView(session: Session) {
    const part = (p: PromptPart, changes: boolean) => ({ ...p, changes, bytes: Buffer.byteLength(p.text) });
    return [
      ...this.systemParts(session).filter((p) => p.text).map((p) => part(p, false)),
      part({ id: "now", label: "当前时间", text: nowLine(new Date()) }, true),
      part({ id: "memory", label: "记忆（MEMORY.md 和主题索引）", text: this.memory.block() }, true),
      part({ id: "recall", label: "召回", text: "每条消息发出时，按它的词从主题笔记、归档和别的会话里找出最多 8 段，放在这条消息前面。" }, true),
      ...this.toolView(session).listed.map((t) => ({
        ...part({ id: t.name, label: t.name, text: JSON.stringify(toTool(t), null, 2) }, false), tool: true,
      })),
    ];
  }

  /** 会话的工作目录：自己选过的，否则新会话的默认目录，否则它自己的目录（照 OpenMausBot 的 task-workspaces） */
  workspaceOf(session: Session) {
    const chosen = session.folder ?? this.defaultWorkspace;
    if (chosen && existsSync(chosen)) return chosen;
    const own = join(this.dataDir, "workspaces", session.id);
    mkdirSync(own, { recursive: true });
    return own;
  }

  /** 换会话的工作目录：要等这段会话空下来；原生会话跟着目录走，换了目录下一轮新开 */
  setWorkspace(value: unknown, session = this.session) {
    const path = validateWorkspace(value, this.dataDir);
    if (path === this.workspaceOf(session)) return path;
    if (session.messageCount) throw new Error("会话开始后工作目录就固定了，换目录请新开一个会话");
    if (this.hasPending(session)) throw new Error("等这段会话处理完再换工作目录");
    session.setFolder(path);
    if (!session.messageCount) session.persistDraft();
    this.emit({ type: "state" });
    void this.prepare(session);
    return path;
  }

  /** 照 OpenMausBot 的 pinTaskCwd：会话第一次运行时把目录记下来，之后改默认目录也不影响它；引擎的原生会话按这个目录接续 */
  private pinWorkspace(session: Session) {
    const cwd = this.workspaceOf(session);
    if (session.folder === undefined) session.setFolder(cwd);
    return cwd;
  }

  /** 新会话的默认工作目录；null 表示每个会话用自己的目录 */
  setDefaultWorkspace(value: unknown) {
    this.defaultWorkspace = value === null || value === "" ? undefined : validateWorkspace(value, this.dataDir);
    this.emit({ type: "state" });
    return this.defaultWorkspace;
  }

  /** 先把外部引擎的进程和原生会话准备好，第一轮不用等冷启动 */
  async prepare(session = this.session) {
    const engineId = this.engineFor(session);
    const adapter = this.engines[engineId]?.adapter;
    if (!adapter?.prepare || this.stopping) return;
    try {
      await this.agents.ready;
      const cwd = this.workspaceOf(session);
      const execution = session.execution;
      await adapter.prepare({
        threadId: session.id, cwd, agents: this.agents.lease(session.id), system: this.systemFor(session), model: (await this.choiceFor(engineId, session)).model,
        resumeCursor: execution?.engine === engineId && execution.workspace === cwd ? execution.cursor : undefined,
      });
    } catch { /* 预热失败不影响之后那一轮 */ }
  }

  /** 外面的状态变了（引擎检测、MCP 连接），让界面刷新 */
  refresh() { this.emit({ type: "state" }); }

  on(fn: (e: AppEvent) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit(e: AppEvent) {
    const turn = this.active;
    if (turn && e.type !== "state" && !e.sessionId) {
      e = { ...e, sessionId: turn.sessionId, turnId: turn.turnId };
      const db = this.turns!;
      switch (e.type) {
        case "approval":
          db.record(turn.turnId, e.type, { id: e.id, tool: e.tool, itemId: e.itemId, risk: e.risk }, "approval");
          break;
        case "approval_done":
          db.record(turn.turnId, e.type, { id: e.id, answer: e.answer }, this.pending.size ? "approval" : "running");
          break;
        case "tool_start": db.record(turn.turnId, e.type, { id: e.id, name: e.name }); break;
        case "tool_running": db.record(turn.turnId, e.type, { id: e.id }); break;
        case "tool_end": db.record(turn.turnId, e.type, { id: e.id, name: e.name, ok: e.ok }); break;
      }
    }
    for (const fn of this.listeners) fn(e);
  }

  // ── 界面调用的操作 ───────────────────────────────────────────────

  post(text: string, session?: Session) {
    if (this.turns) return this.submit(text, session ?? this.session);
    this.inbox.push({ kind: "user", text, at: Date.now(), session });
  }

  submit(text: string, session: Session, sendId: string = randomUUID(), due?: Due, o: { followUp?: FollowUp; origin?: Origin; mode?: Mode } = {}) {
    if (!this.turns || this.inbox.isClosed) throw new Error("收件箱已关闭");
    text = text.trim();
    if (!text) throw new Error("消息不能为空");
    const engine = this.engineFor(session);
    if (session.execution?.engine !== engine) session.setExecution(engine);
    // 开口之后模型就定在这个会话上，别的会话再改默认也不影响它
    if (!session.choiceFor(engine)) session.setChoice(engine, this.choiceOf(engine, session));
    session.persistDraft();
    const mode = this.permissionsFor(session).effectiveMode(o.mode ?? due?.task.target?.mode);
    const receipt = this.turns.accept({ sessionId: session.id, sendId, text, engine, mode, due, origin: o.origin });
    if (receipt.duplicate) return receipt;
    const admission = this.admitSend(session.id, sendId, engine, mode, !!due || !!o.origin, o.followUp);
    if (admission.action === "steer") this.steerInto(this.live!, sendId, text);
    else this.inbox.poke();
    return { ...receipt, admission: admission.action };
  }

  private admitSend(sessionId: string, sendId: string, engine: EngineId, mode: Mode, automated: boolean, followUp?: FollowUp): AdmissionDecision {
    const live = this.live;
    const here = live?.sessionId === sessionId;
    return admit(here ? "direct-busy" : "direct", {
      engineCanSteer: !!live?.adapter.steer, sameTurnSettings: live?.claim.engine === engine && live?.claim.mode === mode, automated, followUp,
    }, { workerBusy: this.busy && !here, queuedAhead: this.turns!.queuedBefore(sessionId, sendId) });
  }

  /** 先把消息挂到这一轮上（执行器就不会再认领它），引擎没收下再放回队列；这一轮要等所有插话都有了结果才收尾 */
  private steerInto(live: NonNullable<App["live"]>, sendId: string, text: string) {
    const db = this.turns!;
    if (!db.attach(live.sessionId, sendId, live.claim.turnId)) { this.inbox.poke(); return; }
    const pending: Promise<void> = live.adapter.steer!(live.sessionId, text).catch(() => "refused" as const).then((outcome) => {
      db.settleSteer(live.sessionId, sendId, live.claim.turnId, outcome);
      if (outcome === "refused") this.inbox.poke();
      this.refresh();
    }).finally(() => live.steers.delete(pending));
    live.steers.add(pending);
  }

  /** 回答权限确认；id 不存在（已经答过）返回 false */
  answer(id: string, a: Answer): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    if (p.approval.once && a === "a") a = "y";
    this.pending.delete(id);
    try { this.emit({ type: "approval_done", id, answer: a }); }
    catch (error) { p.resolve("n"); throw error; }
    p.resolve(a);
    return true;
  }

  get pendingApprovals(): Approval[] { return [...this.pending.values()].map((p) => p.approval); }

  engineFor(session = this.session): EngineId {
    // 旧会话可能记着已经去掉的引擎（比如 pi-rpc），那就回到默认引擎
    const engine = session.execution?.engine;
    return driverOf(engine) ? engine! : this.defaultEngine;
  }

  hasPending(session: Session) {
    return !!this.turns?.hasPending(session.id) || (this.busy && this.session.id === session.id) || this.inbox.pending.some((event) =>
      event.session?.id === session.id);
  }

  /** 每个引擎最近一次选的模型、推理强度、快速档，存在 engine-models.json：新会话从这里开始 */
  private get modelsFile() { return join(this.dataDir, "engine-models.json"); }
  get engineChoices(): Partial<Record<EngineId, EngineChoice>> {
    try {
      const raw = JSON.parse(readFileSync(this.modelsFile, "utf8")) as Record<string, string | EngineChoice>;
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? { model: v } : v]));
    } catch { return {}; }
  }
  /** null 清掉这一项回到默认，undefined 不动 */
  setEngineChoice(engine: EngineId, change: { [K in keyof EngineChoice]?: EngineChoice[K] | null }, session = this.session) {
    const all = { ...this.engineChoices, [engine]: this.choiceOf(engine, session) };
    const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined));
    const next: Record<string, unknown> = { ...all[engine], ...given };
    if ("model" in given && !("effort" in given) && given.model !== all[engine]?.model) delete next.effort;
    all[engine] = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null && v !== undefined)) as EngineChoice;
    writeFileSync(this.modelsFile, JSON.stringify(all, null, 2));
    session.setChoice(engine, all[engine]!);
    this.emit({ type: "state" });
  }
  /** 这个会话在这个引擎上的选择；还没选过就是最近一次的 */
  choiceOf(engine: EngineId, session = this.session): EngineChoice { return session.choiceFor(engine) ?? this.engineChoices[engine] ?? {}; }
  /** 这一轮实际用的：没选模型时取引擎列表里标了默认的那个，不让引擎自己的配置挑一个账号用不了的 */
  private async choiceFor(engine: EngineId, session: Session): Promise<EngineChoice> {
    const choice = this.choiceOf(engine, session);
    if (choice.model || driverOf(engine) === "pi") return choice;
    const fallback = (await this.listEngineModels(engine).catch(() => [])).find((m) => m.isDefault)?.id;
    return { ...choice, ...(fallback && { model: fallback }) };
  }
  private modelLists = new Map<EngineId, Promise<EngineModel[]>>();
  listEngineModels(engine: EngineId): Promise<EngineModel[]> {
    const adapter = this.engines[engine]?.adapter;
    if (!adapter?.listModels) return Promise.resolve([]);
    let list = this.modelLists.get(engine);
    if (!list) {
      list = adapter.listModels();
      list.catch(() => this.modelLists.delete(engine));
      this.modelLists.set(engine, list);
    }
    return list;
  }

  setEngine(value: unknown, session = this.session) {
    const engine = engineId(value);
    if (engine === this.engineFor(session)) return;
    if (!this.engines[engine]) throw new Error(`${this.labelOf(engine)} 未安装或未配置`);
    if (this.hasPending(session)) throw new Error("等这段会话处理完再切换执行引擎");
    session.setExecution(engine);
    if (session === this.session) this.injector.reset();
    this.emit({ type: "state" });
    void this.prepare(session);
  }

  shutdown() {
    this.stopping = true;
    this.inbox.close();
    this.abortActive();
    this.agents.close();
    for (const instance of Object.values(this.engines)) void instance?.dispose();
  }

  /** 人点了停止：这一轮停下；它属于一棵委派树的话，整棵树一起停 */
  stop(sessionId = this.session.id, turnId?: string) {
    if (turnId && this.active?.turnId !== turnId) return false;
    if (!this.activeAbort || sessionId !== this.session.id || this.activeAbort.signal.aborted) return false;
    if (this.liveRoot && this.coordinator) {
      this.coordinator.stop(this.liveRoot, sessionId);
      this.turns!.cancelOrigins(this.coordinator.list(this.liveRoot).map((a) => a.id));
    }
    this.abortActive();
    return true;
  }

  private abortActive() {
    if (!this.activeAbort || this.activeAbort.signal.aborted) return;
    this.activeAbort.abort();
    for (const { id } of this.pendingApprovals) this.answer(id, "n");
  }

  setMode(m: Mode, session?: Session) {
    if (!MODES.includes(m)) throw new Error(`没有这个模式：${m}`);
    const permissions = session ? this.permissionsFor(session) : this.perms;
    permissions.mode = m;
    permissions.reset();
    this.emit({ type: "state" });
  }

  private switchTo(s: Session) {
    if (this.busy) throw new Error("正在回复，等这一轮结束再换会话");
    this.useSession(s);
    this.perms.reset();
    this.emit({ type: "state" });
    void this.prepare(s);
  }

  private useSession(s: Session) {
    if (s === this.session) return;
    this.session = s;
    this.autoCompactOff = false;
    this.injector.reset();
  }
  createSession() {
    const session = this.store.create(this.brain?.model.id, { draft: this.draftSessions });
    this.sessions.set(session.id, session);
    return session;
  }

  getSession(id: string) {
    const known = this.sessions.get(id);
    if (known) return known;
    const session = this.store.open(id);
    this.sessions.set(id, session);
    return session;
  }

  archive(id: string) {
    if (this.turns?.hasPending(id) || (this.busy && this.session.id === id)) throw new Error("等这段对话处理完再删除");
    this.store.trash(id);
    this.captureQueue.delete(`${this.channel}:${id}`);
    this.captureResults.delete(`${this.channel}:${id}`);
    this.sessions.delete(id);
  }
  newSession() { this.switchTo(this.createSession()); }
  openSession(id: string) { this.switchTo(this.getSession(id)); }

  trashSession(id: string) {
    if (this.busy || this.inbox.size) throw new Error("等当前消息处理完再删除对话");
    this.archive(id);
    if (id === this.session.id) this.switchTo(this.store.latest({ withMessages: this.draftSessions }) ?? this.createSession());
    else this.emit({ type: "state" });
  }

  cancelTask(id: string): Task { const t = this.scheduler.cancel(id); this.emit({ type: "state" }); return t; }

  /** 手动折叠（/compact）；跑一轮时调用会等不到，界面应先判断 busy */
  async compactNow() {
    if (this.busy) throw new Error("正在回复，等这一轮结束再折叠");
    if (!this.brainOf()) throw new Error("当前执行引擎自行管理上下文");
    this.busy = true;
    try { await this.runCompact(true); } finally { this.busy = false; this.emit({ type: "state" }); }
  }

  // ── 主循环 ───────────────────────────────────────────────────────

  /** 记忆内容跨会话共享，整理进度只对应当前查看的会话。 */
  memoryStatus(session = this.session) {
    if (!this.extract) return "off";
    if (!this.brain) return "unavailable";
    const key = `${this.channel}:${session.id}`;
    if (this.capturing === key) return "running";
    if (this.captureQueue.has(key)) return "pending";
    return this.captureResults.get(key) ?? "idle";
  }

  /** 正在回复时不做，每次只取最早的一批，保留未处理的轮次。 */
  async captureQuiet(now = Date.now(), quietMs = CAPTURE_QUIET_MS) {
    if (this.capturing || this.busy || !this.brain) return;
    const due = [...this.captureQueue].find(([, q]) => q.turns.length >= CAPTURE_BATCH_SIZE || now - q.last >= quietMs);
    if (!due) return;
    const [sessionId, q] = due;
    this.captureQueue.delete(sessionId);
    const turns = q.turns.splice(0, CAPTURE_BATCH_SIZE);
    if (q.turns.length) this.captureQueue.set(sessionId, q);
    this.capturing = sessionId;
    const id = sessionId.replace(/^\w+:/, "");
    try {
      this.emit({ type: "state" });
      const events = await extractMemories({ brain: this.brain, memory: this.memory, turns, sessionId });
      if (events.some((e) => e.type === "added")) this.captureResults.delete(sessionId);
      else this.captureResults.set(sessionId, "empty");
      for (const event of events) this.emit({ type: "memory", event, sessionId: id });
    } catch (e) {
      this.captureResults.set(sessionId, "failed");
      this.emit({ type: "error", sessionId: id, message: `记忆整理失败：${errText(e)}` });
    } finally {
      this.capturing = undefined;
      this.emit({ type: "state" });
    }
  }

  checkTasks(now = new Date()) {
    void this.captureQuiet(now.getTime());
    if (this.inbox.isClosed && this.turns) return;
    const due = this.scheduler.takeDue(now, (d) => this.deliver(d));
    if (++this.ticks % 3 === 0) {
      void this.scheduler.checkWaits(now).then((done) => {
        for (const { wait, met } of done) this.deliver(waitDue(wait, met));
        if (done.length) this.refresh();
      });
    }
    this.inbox.poke();
    if (due.length) this.refresh();
  }

  /** 一次自动化或 wait 送进它的会话；别的 komo 的、会话已归档的返回 false，留着等下次 */
  private deliver(d: Due): boolean {
    const { target, id, created, next, fires } = d.task;
    if (target && (target.channel !== this.channel || target.root !== this.root)) return false;
    if (!this.turns) {
      this.inbox.push({ kind: "task", due: d, at: Date.now() });
      return true;
    }
    let session = this.session;
    if (target) {
      try { session = this.getSession(target.sessionId); }
      catch { return false; }
    }
    this.submit(taskMessage(d), session, `task:${id}:${created}:${next ?? fires[0]?.at}`, d);
    return true;
  }

  private async dispatch(claim: Claim) {
    const db = this.turns!;
    try {
      const session = this.getSession(claim.sessionId);
      session.refresh();
      this.useSession(session);
    } catch (error) {
      db.finish(claim.turnId, "failed", errText(error));
      this.refresh();
      return;
    }
    this.active = claim;
    try {
      await this.turn(claim.text, claim.due || claim.origin ? "task" : "user", claim.sendIds.length, claim.due);
    } finally {
      this.active = undefined;
    }
  }

  /**
   * 一直取收件箱跑下去，直到输入关了（且 keepAlive 不要求再等）。
   * command：用户消息以 / 开头时先给界面处理，返回 true 表示处理了，"exit" 表示退出。
   * idle：每次要等下一条之前调用（命令行在这里显示提示符）。
   */
  async run(o: { merge: boolean; keepAlive?: () => boolean; command?: (line: string) => Promise<boolean | "exit">; idle?: () => void }) {
    if (this.ticker) throw new Error("执行器已经启动");
    this.checkTasks();
    this.ticker = setInterval(() => this.checkTasks(), 5000);
    const hooks = this.turns ? webhookServer(this.scheduler, HOOK_PORT, (d) => { this.deliver(d); this.refresh(); }) : undefined;
    try {
      for (;;) {
        o.idle?.();
        const next = await this.inbox.nextTurn(o.merge, o.keepAlive, () => this.turns?.claim(o.merge));
        if (!next) break;
        if (next.kind === "claim") {
          if (this.stopping) this.turns!.finish(next.claim.turnId, "interrupted", "准备执行时应用退出。");
          else await this.dispatch(next.claim);
          continue;
        }
        if (next.session) {
          this.scoped = true;
          this.useSession(next.session);
        }
        if (next.kind === "compact") {
          try { await this.compactNow(); } finally { next.finish(); }
          continue;
        }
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
      hooks?.close();
    }
  }

  private async runCompact(force: boolean, signal?: AbortSignal) {
    const brain = this.brainOf();
    if (!brain) return;
    this.emit({ type: "status", label: "折叠中" });
    try {
      const r = await compact({ brain, session: this.session, settings: this.settingsOf(), sessionId: this.sessionKey, force, signal });
      if (r.status === "skipped" && r.reason === "summary not smaller") this.autoCompactOff = true;
      if (r.status === "done") this.injector.reset(); // 摘要里不一定有记忆，下一轮重新放
      this.emit({ type: "status", label: null });
      this.emit({ type: "compact", result: r, force });
    } catch (e) {
      this.emit({ type: "status", label: null });
      this.emit({ type: "error", message: `折叠失败：${errText(e)}` });
    }
  }

  /** 跑一轮：用户消息和定时任务都走这里。引擎只管一轮里的循环，事件流回来后由这里折成会话消息、转给界面 */
  async turn(user: string, kind: "user" | "task", merged: number, due?: Due) {
    if (this.busy) throw new Error("执行器正在处理另一轮");
    this.busy = true;
    this.messageTime = this.active?.receivedAt ?? Date.now();
    const controller = this.activeAbort = new AbortController();
    const claim = this.active;
    const finish = (state: "completed" | "failed" | "cancelled", error?: string) => {
      if (!claim) return;
      if (this.stopping && state !== "completed") this.turns!.finish(claim.turnId, "interrupted", "应用在执行时退出，请核对已完成的操作。");
      else this.turns!.finish(claim.turnId, state, error);
    };
    let token: string | undefined;
    let unsubscribe: (() => void) | undefined;
    try {
      if (claim && kind === "user") this.emit({ type: "input", text: user, merged });
      const origin = claim?.origin;
      this.emit({ type: "turn_start", kind, user, due, merged, ...(origin && { note: origin.kind === "assignment" ? `委派 ${origin.assignmentId}` : `委派 ${origin.assignmentId} 的结果` }) });
      const engineId = claim?.engine ?? this.engineFor();
      const instance = this.engines[engineId];
      if (!instance) {
        throw new Error(`${this.labelOf(engineId)} 未安装、未配置或已移除，请换一个 AI`);
      }
      if (driverOf(engineId) === "pi" && !this.autoCompactOff) await this.runCompact(false, controller.signal);
      if (controller.signal.aborted) { finish("cancelled"); return; }
      const session = this.session;
      const history = session.view().messages;
      this.memEvents = [];
      const t0 = Date.now();
      const execution = session.execution;
      const cwd = this.pinWorkspace(session);
      const perms = this.perms;
      const mode = perms.effectiveMode(claim?.mode);
      const adapter = instance.adapter;
      const turnId = claim?.turnId ?? randomUUID();
      await this.agents.ready;
      const mount = this.agents.mint(this.agentsTurn(session.id, turnId, engineId, mode));
      token = mount.token;
      this.liveTurnId = turnId;
      this.liveRoot = this.agentsTurn(session.id, turnId, engineId, mode).rootId;
      const fold = new TurnFold(driverOf(engineId)!, user);
      const completed = deferred<Completed>();
      const names = new Map<string, { name: string; args: unknown }>();
      let engineTurn: string | undefined;
      let cursor: string | undefined;
      unsubscribe = adapter.onEvent((e) => {
        if (e.threadId !== session.id || (engineTurn && e.turnId && e.turnId !== engineTurn) || controller !== this.activeAbort) return;
        fold.add(e);
        switch (e.type) {
          case "session.started": if (e.sessionId) cursor = e.sessionId; break;
          case "content.delta": this.emit(e.streamKind === "reasoning" ? { type: "thinking", delta: e.delta } : { type: "text", delta: e.delta }); break;
          case "item.started":
            names.set(e.itemId!, { name: e.title, args: e.input });
            this.emit({ type: "tool_start", id: e.itemId!, name: e.title, args: e.input });
            break;
          case "item.updated": this.emit({ type: "tool_running", id: e.itemId! }); break;
          case "item.completed":
            if (e.itemType === "tool") {
              const tool = names.get(e.itemId!);
              this.emit({ type: "tool_end", id: e.itemId!, name: tool?.name ?? "tool", args: tool?.args, ok: e.ok, output: e.output });
            } else if (e.itemType === "user_message") {
              this.messageTime = Date.now();
              this.emit({ type: "input", text: e.text, merged: 1 });
            }
            break;
          case "request.opened": void this.resolveRequest(adapter, e, claim?.mode, controller); break;
          case "turn.completed": completed.resolve(e); break;
        }
      });
      const started = await adapter.sendTurn({
        threadId: session.id, text: user, system: this.systemFor(session, engineId), ...await this.choiceFor(engineId, session), history, cwd, approvalMode: mode, agents: mount,
        resumeCursor: execution?.engine === engineId && execution.workspace === cwd ? execution.cursor : undefined,
        context: turnContext({ now: new Date(), memory: this.injector.next(), recalled: kind === "user" ? recall(this.memory, user, () => conversationDocs(this.conversations(), session.id)) : undefined }),
        traceSession: this.sessionKey,
        metadata: { ...(claim && { turnId: claim.turnId }), mode, trigger: kind, channel: this.channel, ...(due ? { task: due.task.id } : {}) },
        tags: kind === "task" ? ["schedule"] : undefined,
      });
      engineTurn = started.turnId;
      const live = claim && adapter.steer ? this.live = { adapter, sessionId: session.id, claim, engineTurn, steers: new Set() } : undefined;
      const interrupt = () => { void adapter.interruptTurn(session.id, started.turnId); };
      if (controller.signal.aborted) interrupt();
      else controller.signal.addEventListener("abort", interrupt, { once: true });
      const done = await completed.promise;
      if (live) {
        this.live = undefined;
        while (live.steers.size) await Promise.all(live.steers);
      }
      const stop = done.stopReason === "interrupted" ? "aborted" : done.stopReason;
      const messages = fold.messages();
      session.appendMessages(messages, claim?.turnId);
      if (cursor) session.setExecution(engineId, cursor, cwd);
      finish(stop === "done" ? "completed" : stop === "aborted" ? "cancelled" : "failed", done.error);
      this.emit({
        type: "turn_end", steps: fold.steps, ms: Date.now() - t0, usage: done.usage, traceId: done.traceId ?? "", stop, error: done.error,
        context: contextTokens(session.view()), contextLimit: this.settingsOf(session).triggerTokens,
      });
      // 定时任务那一轮没有用户的话；这一轮已经用工具记过东西也不排，免得重复
      if (kind === "user" && this.brain && this.extract && stop === "done" && !this.memEvents.some((e) => e.via === "tool" && e.type !== "rejected")) {
        const q = this.captureQueue.get(this.sessionKey) ?? { turns: [], last: 0 };
        // 这一轮里的插话也可能包含用户明确说过的偏好。
        const inputs = userTextsOf(messages.slice(1));
        q.turns.push({ user: [user, ...inputs].filter(Boolean).join("\n"), reply: fold.reply });
        q.last = Date.now();
        this.captureQueue.set(this.sessionKey, q);
      }
      for (const event of this.memEvents) this.emit({ type: "memory", event });
      if (origin) this.finishAssignmentTurn(session.id, stop === "done", stop === "done" ? fold.reply : done.error ?? stop);
    } catch (error) {
      if (claim?.origin) this.finishAssignmentTurn(claim.sessionId, false, errText(error));
      finish(controller.signal.aborted ? "cancelled" : "failed", errText(error));
      if (!controller.signal.aborted) this.emit({ type: "error", message: errText(error) });
    } finally {
      unsubscribe?.();
      this.live = undefined;
      if (token) this.agents.revoke(token);
      this.liveTurnId = undefined;
      this.messageTime = undefined;
      this.liveRoot = undefined;
      this.activeAbort = undefined;
      for (const { id } of this.pendingApprovals) this.answer(id, "n");
      this.busy = false;
      this.emit({ type: "state" });
    }
  }

  /** agents 服务里这一轮能做什么：会话、根请求、委派深度。人发起的一轮自己是根 */
  private agentsTurn(sessionId: string, turnId: string, engine: EngineId, mode: Mode): AgentsTurn {
    const origin = this.active?.turnId === turnId ? this.active.origin : undefined;
    const a = origin && this.coordinator?.get(origin.assignmentId);
    if (!a) return { sessionId, turnId, rootId: turnId, depth: 0, engine, mode };
    return { sessionId, turnId, rootId: a.rootId, depth: origin!.kind === "assignment" ? a.depth : a.depth - 1, engine, mode };
  }

  /** 每一轮自己的 delegate：知道这一轮在树里的位置 */
  private delegateTool(turn?: AgentsTurn): ToolDef {
    const coordinator = this.coordinator!;
    return {
      ...defineTool({
        name: "delegate",
        description: "Hand a self-contained piece of work to a helper that runs in a new conversation of its own, on the same engine and permissions. " +
          "Use it for independent subtasks that do not need this conversation's back-and-forth. The brief must stand alone: the helper sees nothing else. " +
          "The result comes back to this conversation by itself as a new message and you continue then; do not wait, poll or delegate the same work twice. " +
          "After delegating, end your turn unless you have other independent work.",
        parameters: Type.Object({
          task: Type.String({ description: "The complete brief: goal, inputs, constraints, and what to return" }),
          done_when: Type.Optional(Type.String({ description: "How the helper knows it is finished, e.g. 列出三家供应商的报价和交期" }),),
        }),
        run: ({ task, done_when }) => {
          if (!turn) throw new Error("只能在对话运行时委派任务");
          let child: Session | undefined;
          try {
            const a = coordinator.assign({ sessionId: turn.sessionId, rootId: turn.rootId, depth: turn.depth, engine: turn.engine, mode: turn.mode }, task, done_when, () => {
              child = this.store.create(this.brain?.model.id);
              child.setExecution(turn.engine);
              child.setMcpSelection(this.getSession(turn.sessionId).mcpSelection);
              child.setChoice(turn.engine, this.choiceOf(turn.engine, this.getSession(turn.sessionId)));
              this.sessions.set(child.id, child);
              this.permissionsFor(child).mode = this.permissionsFor(this.getSession(turn.sessionId)).mode;
              return child.id;
            });
            const brief = `[assignment ${a.id} from conversation ${turn.sessionId}]\n${task}${done_when ? `\nDone when: ${done_when}` : ""}\n\n` +
              "Your final reply is returned to the requesting conversation automatically, so make it the complete result.";
            this.submit(brief, child!, `assign:${a.id}`, undefined, { origin: { kind: "assignment", assignmentId: a.id }, mode: turn.mode });
            this.emit({ type: "state" });
            return `Delegated as ${a.id} (depth ${a.depth}) in conversation ${child!.id}. Its result will come back here as a new message; end your turn now unless you have other independent work.`;
          } catch (error) {
            if (error instanceof Refusal) throw error;
            throw new Error(`delegation failed: ${errText(error)}`);
          }
        },
      }),
      risk: "write", source: "agents",
    };
  }

  /**
   * 委派开出来的会话跑完一轮：它自己委派出去的活都回来了（或者这一轮失败了），这次委派才算结束，
   * 结算预算，把最后的回复作为新消息送回发起的会话
   */
  private finishAssignmentTurn(sessionId: string, ok: boolean, text: string) {
    const coordinator = this.coordinator;
    const mine = coordinator?.forSession(sessionId);
    if (!coordinator || !mine || mine.status !== "running" || (ok && coordinator.outstanding(sessionId))) return;
    const id = mine.id;
    const { assignment, deliver, stopped } = coordinator.settle(id, ok, text);
    if (stopped) this.turns!.cancelOrigins(coordinator.list(assignment.rootId).map((a) => a.id));
    if (!deliver) return;
    try {
      this.submit(deliver, this.getSession(assignment.parentSession), `settle:${id}`, undefined, { origin: { kind: "settled", assignmentId: id }, mode: assignment.mode });
    } catch (error) {
      this.emit({ type: "error", message: `委派 ${id} 的结果没能送回：${errText(error)}` });
    }
  }

  /** 引擎问能不能做：沙盒扩权每次问人；其余按会话的权限模式，可能直接放行 */
  private async resolveRequest(adapter: ProviderAdapter, e: Extract<RuntimeEvent, { type: "request.opened" }>, ceiling: Mode | undefined, controller: AbortController) {
    const itemId = e.itemId ?? e.requestId;
    let allowed = false;
    try {
      if (!controller.signal.aborted) {
        allowed = e.requiresExplicitApproval
          ? await this.requestApproval({ tool: e.tool, args: e.input, risk: e.risk, mode: "ask", itemId, once: true }) !== "n"
          : (await this.perms.decide(e.tool, e.risk, e.input, itemId, ceiling)).allowed;
      }
    } finally {
      await adapter.respondToRequest(e.threadId, e.requestId!, { behavior: allowed && !controller.signal.aborted ? "allow" : "deny" });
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
          const brief = /^\[assignment (\S+) from conversation [^\]]*\]\n(.*)/.exec(t);
          if (brief) { title = `委派 ${brief[1]} · ${brief[2]}`.slice(0, 40); break; }
          if (t && !isAutomatedText(t) && !t.startsWith(SUMMARY_HEADER)) { title = t.split("\n")[0].slice(0, 40); break; }
        }
      } catch { /* 坏掉的会话文件只显示 id */ }
      sessions.push({ id, mtime: mtime.getTime(), title, messages });
    }
    return sessions;
  }

  /** 存着的会话的消息（给 session_search 和召回）；最近 200 段 */
  conversations(): Conversation[] {
    const out: Conversation[] = [];
    for (const { id } of this.store.list().slice(0, 200)) {
      let s;
      try { s = id === this.session.id ? this.session : this.store.open(id); } catch { continue; }
      const messages = s.entries.flatMap((e) => {
        if (e.type !== "message" || (e.message.role !== "user" && e.message.role !== "assistant")) return [];
        const c = e.message.content;
        const text = stripContext(typeof c === "string" ? c : c.map((x) => (x.type === "text" ? x.text : "")).join("\n")).trim();
        return text ? [{ id: e.id, ts: e.ts, role: e.message.role, text }] : [];
      });
      if (messages.length) out.push({ id, messages });
    }
    return out;
  }

  get facts(): readonly Fact[] { return this.memory.facts; }

  /** 当前会话摊平成显示用的条目：折叠过的先放摘要 */
  history(session = this.session): HistoryItem[] {
    const out: HistoryItem[] = [];
    const results = new Map<string, { ok: boolean; output: string }>();
    const msgs: Message[] = session.view().messages;
    for (const m of msgs) {
      if (m.role === "toolResult") results.set(m.toolCallId, { ok: !m.isError, output: m.content.map((c) => (c.type === "text" ? c.text : "")).join("") });
    }
    for (const m of msgs) {
      if (m.role === "user") {
        const text = stripContext(typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
        if (text.startsWith(SUMMARY_HEADER)) out.push({ role: "summary", text: text.slice(SUMMARY_HEADER.length).trim() });
        else out.push({ role: isAutomatedText(text) ? "task" : "user", text, timestamp: m.timestamp });
      } else if (m.role === "assistant") {
        for (const c of m.content) {
          if (c.type === "text" && c.text.trim()) out.push({ role: "assistant", text: c.text, timestamp: m.timestamp });
          if (c.type === "toolCall") out.push({ role: "tool", id: c.id, name: c.name, args: c.arguments, ...(results.get(c.id) ?? { ok: false, output: "(没有结果)" }) });
        }
      }
    }
    return out;
  }
}

/** 按环境变量装好一个 App：模型、文件 MCP、沙盒 bash。命令行和网页共用 */
export async function appFromEnv(channel: Channel, o: {
  mode?: string; draftSessions?: boolean; enginePaths?: EnginePaths; session?: (store: SessionStore) => Session | undefined;
  /** 已经装好的模型（桌面版从设置里来）；给了就不读环境变量 */
  brain?: Brain;
  /** 不在这里连 MCP（桌面版交给 McpManager 在后台连） */
  skipMcp?: boolean;
} = {}) {
  const defaultEngine = engineId(process.env.KOMO_ENGINE || "pi");
  const piConfigured = process.env.LLM_BASE_URL && process.env.LLM_API_KEY && (process.env.KOMO_MODEL || process.env.LLM_MODEL);
  const brain = o.brain ?? (piConfigured || (defaultEngine === "pi" && channel !== "desktop") ? brainFromEnv() : undefined);
  const engines = createEngines(o.enginePaths);
  if (!engines[defaultEngine as keyof typeof engines] && !(defaultEngine === "pi" && brain) && channel !== "desktop") throw new Error(`${ENGINE_LABELS[driverOf(defaultEngine)!]} 未安装或找不到命令`);
  const root = fsRoot();
  const configured = o.skipMcp ? { servers: [], errors: [] } : configuredMcpServers();
  const mcp = o.skipMcp
    ? { tools: [], connections: [], errors: [] as string[], close: async () => {} }
    : await loadMcp(configured.servers);
  mcp.errors.unshift(...configured.errors);
  const store = new SessionStore();
  const mode = (MODES as string[]).includes(o.mode ?? "") ? (o.mode as Mode) : "auto";
  const app = new App({
    brain, engines, defaultEngine, root, channel, mode, extraTools: mcp.tools, shell: sandboxAvailable(),
    workspace: process.env.KOMO_FS_ROOT ? validateWorkspace(process.env.KOMO_FS_ROOT, defaultDataDir()) : null,
    extract: process.env.KOMO_MEMORY_EXTRACT !== "0", session: o.session?.(store), draftSessions: o.draftSessions,
  });
  return { app, mcp };
}

/** 定时任务和委派送进会话的消息，不是人说的话 */
function isAutomatedText(text: string) {
  return /^\[(automation |check back |wait |scheduled task |assignment )/.test(text);
}

