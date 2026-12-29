import { memoryInput, type Hindsight } from "./hindsight.js";
/**
 * komo 的核心：把会话、工具、记忆、定时任务、权限、收件箱接在一起，一轮一轮地跑。各部分的细节在同目录的文件里：
 *   approvals 权限确认   engine-registry 引擎和模型选择   delegation 委派   capture-queue 记忆整理的时机   views 给界面看的列表和历史
 * 命令行（surfaces/cli.ts）和网页（surfaces/server.ts）只是两种界面，
 * 它们往 App 里送消息（post）、回答权限确认（answer），再订阅 App 发出的事件（on）来显示。
 *
 *   事件            turn_start → text / tool_start / tool_end / approval → turn_end → memory
 *                   另外有 status（折叠中、整理记忆）、compact、state（会话、模式、任务、记忆变了）
 *   Langfuse        session 是 <channel>:<会话 id>，例如 cli:ab612016、web:ab612016；trace metadata 带 channel
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { askEngine } from "../engines/ask.js";
import type { EngineChoice, EngineModel, ProviderAdapter, ProviderInstance, RuntimeEvent } from "../engines/contract.js";
import { deferred } from "../engines/transport.js";
import { compact, compactionSettings, contextTokens } from "../harness/compact.js";
import { MemoryInjector, nowLine, turnContext, userTextsOf } from "../harness/context.js";
import { askBrain, type Brain } from "../harness/model.js";
import { joinParts, systemParts, type PromptPart } from "../harness/prompts/system.js";
import { hiddenTools, listedTools } from "../mcp/agents/bridge.js";
import { AgentsHost, type AgentsTurn } from "../mcp/agents/host.js";
import { conversationDocs, recall, type Conversation } from "../memory/recall.js";
import { Skills, skillTools, type SkillEvent } from "../memory/skills.js";
import { Memory, type Fact, type MemoryEvent } from "../memory/store.js";
import { memoryTools } from "../memory/tools.js";
import { driverOf, engineId, type EngineId } from "../shared/engine-id.js";
import { errText } from "../shared/errors.js";
import { selectionMarker, studyGuidance, studyImages } from "./study.js";
import { dataDir as defaultDataDir } from "../shared/paths.js";
import { MODES, type Answer, type Mode } from "../tools/permission.js";
import { bashTool } from "../tools/shell.js";
import { workspacePath, workspaceTools } from "../tools/workspace.js";
import { showTools } from "../tools/show.js";
import { BUILTIN_TOOLS, toTool, type ToolDef } from "../tools/tool.js";
import { searchProvider, webTools } from "../tools/web.js";
import { admit, type AdmissionDecision, type FollowUp } from "./admission.js";
import { Brief, briefTool } from "./brief.js";
import { Approvals } from "./approvals.js";
import { localQuery, questionOf } from "./turn-memory.js";
import { CaptureQueue } from "./capture-queue.js";
import { Coordinator } from "./coordinator.js";
import { Delegation } from "./delegation.js";
import { EngineRegistry, type ChoiceChange, type PiProvider } from "./engine-registry.js";
import type { AppEvent, Approval, Channel, HistoryItem } from "./events.js";
import { TurnFold } from "./fold.js";
import { Inbox } from "./inbox.js";
import { Scheduler, scheduleTools, taskMessage, waitMessage, webhookServer, type Due, type Task, type Wait } from "./schedule.js";
import { SessionStore, type Session } from "./session.js";
import { SkillReview } from "./skill-review.js";
import { TurnStore, type Claim, type Origin } from "./turn-store.js";
import { conversations, history, sessionList } from "./views.js";
import { validateWorkspace } from "./workspace.js";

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
  /** 扒谱（桌面）：给每个引擎的工具，每轮告诉模型的「现在开着哪首歌」，以及用户插话时通知一声，别让等扒谱的工具挡着 */
  music?: { tools: (sessionId: () => string) => ToolDef[]; open: (sessionId: string) => string | undefined; heard?: (sessionId: string) => void };
  /** 测试用：额外给 Pi 的工具 */
  piTools?: ToolDef[];
  hindsight?: Hindsight;
  /** 每轮结束后自动抽取记忆，默认开 */
  extract?: boolean;
  timeZone?: string;
  session?: Session;
  draftSessions?: boolean;
}

const HOOK_PORT = Number(process.env.KOMO_HOOK_PORT) || 7787;

const waitDue = (w: Wait, met: boolean): Due => ({
  late: 0, message: waitMessage(w, met),
  task: { id: w.id, name: w.label, prompt: w.label, when: "schedule", enabled: true, next: null, created: w.created, runs: 0, fires: [{ at: new Date().toISOString(), late: 0 }], ...(w.target && { target: w.target }) },
});
type Completed = Extract<RuntimeEvent, { type: "turn.completed" }>;

const mcpId = (t: ToolDef) => `${t.source}/${t.name}`;

export class App {
  private readonly registry: EngineRegistry;
  readonly agents: AgentsHost;
  readonly defaultEngine: EngineId;
  readonly root: string;
  readonly channel: Channel;
  readonly memory: Memory;
  readonly scheduler: Scheduler;
  readonly store: SessionStore;
  private readonly approvals: Approvals;
  readonly inbox = new Inbox();
  readonly turns?: TurnStore;
  /** 委派树和预算；只有持久队列（桌面、网页）才有 */
  readonly coordinator?: Coordinator;
  private readonly delegation?: Delegation;
  private readonly sessions = new Map<string, Session>();
  private active?: Claim;
  private stopping = false;
  get activeTurnId() { return this.active?.turnId; }
  private agentsTools: ToolDef[] = [];
  private baseTools: ToolDef[];
  private readonly piExtra: ToolDef[];
  private readonly music: AppOptions["music"];
  readonly dataDir: string;
  /** 新会话默认的工作目录；undefined 时每个会话用 <数据目录>/workspaces/<会话> */
  defaultWorkspace?: string;
  hindsight?: Hindsight;
  memoryService?: string;
  readonly extract: boolean;
  readonly hasBash: boolean;
  session: Session;
  /** 正在跑一轮（含折叠和记忆抽取） */
  busy = false;

  private injector: MemoryInjector;
  private skillInjector: MemoryInjector;
  readonly skills: Skills;
  private readonly review: SkillReview;
  private skillEvents: SkillEvent[] = [];
  private listeners = new Set<(e: AppEvent) => void>();
  private memEvents: MemoryEvent[] = [];
  private readonly capture: CaptureQueue;
  /** 每日简报，只有桌面有 */
  readonly brief?: Brief;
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
    const dir = this.dataDir = o.dataDir ?? defaultDataDir();
    this.registry = new EngineRegistry({ engines: o.engines, brain: o.brain, choicesFile: join(dir, "engine-models.json"), piTools: (cwd) => this.piToolsFor(cwd) });
    this.agents = new AgentsHost({
      tools: (turn) => this.sharedTools(this.getSession(turn.sessionId), turn),
      idleTools: (sessionId) => this.sharedTools(this.getSession(sessionId)),
      permit: async (turn, tool, args, itemId) => {
        const result = await this.permsOf(this.getSession(turn.sessionId)).check(tool, args, itemId, turn.mode);
        if (result.allowed && itemId && this.liveTurnId === turn.turnId) this.emit({ type: "tool_running", id: itemId });
        return result;
      },
    });
    this.defaultEngine = o.defaultEngine ?? "pi";
    this.root = o.root;
    this.channel = o.channel;
    this.defaultWorkspace = o.workspace === null ? undefined : o.workspace ?? o.root;
    this.piExtra = o.piTools ?? [];
    this.music = o.music;
    this.memory = new Memory(join(dir, "memory"));
    this.scheduler = new Scheduler(join(dir, "tasks.json"), o.timeZone);
    this.store = new SessionStore(join(dir, "sessions"));
    this.draftSessions = o.draftSessions ?? false;
    if (this.channel !== "cli") {
      this.turns = new TurnStore(join(dir, "runtime.sqlite"), this.root, this.channel);
      this.coordinator = new Coordinator(this.turns.database);
      this.delegation = new Delegation(this.coordinator, this.turns, {
        getSession: (id) => this.getSession(id), openChild: (turn) => this.openChild(turn),
        submit: (text, session, sendId, due, opts) => this.submit(text, session, sendId, due, opts), emit: (e) => this.emit(e),
      });
    }
    this.approvals = new Approvals(o.mode ?? "auto", !!this.turns, (e) => this.emit(e));
    this.session = o.session ?? this.createSession();
    this.sessions.set(this.session.id, this.session);
    this.injector = new MemoryInjector(this.memory);
    this.skills = new Skills(join(dir, "skills"));
    this.skillInjector = new MemoryInjector(this.skills);
    this.review = new SkillReview({ skills: this.skills, ask: (system, text) => this.ask(system, text), onChange: (event, sessionId) => { this.emit({ type: "skill", event, sessionId }); this.refresh(); } });
    this.hindsight = o.hindsight;
    this.extract = o.extract ?? true;
    this.capture = new CaptureQueue(this.memory, () => this.brain, (e) => this.emit(e));
    this.hasBash = !!o.shell;
    if (this.channel === "desktop") {
      this.brief = new Brief({
        file: join(dir, "brief.json"), tools: () => [...this.agentsTools, ...webTools()], ask: (system, text) => this.ask(system, text),
        resolvePath: (path) => workspacePath({ cwd: this.workspaceOf(this.session), dataDir: this.dataDir }, path),
        about: () => this.memory.block(), onChange: () => this.refresh(),
        onNews: (items) => this.emit({ type: "brief", count: items.length, title: items[0].title }),
      });
    }
    this.baseTools = [
      ...BUILTIN_TOOLS,
      ...showTools({ cwd: () => this.workspaceOf(this.session), dataDir: this.dataDir }),
      ...memoryTools({
        memory: this.memory, sessionId: () => this.session.id, conversations: () => this.conversations(),
        onChange: (e) => { this.memEvents.push(e); },
      }),
      ...skillTools({ skills: this.skills, onChange: (e) => { this.skillEvents.push(e); } }),
      ...scheduleTools({
        scheduler: this.scheduler, messageTime: () => this.messageTime, onChange: () => this.emit({ type: "state" }), runNow: (d) => this.deliver(d),
        target: this.turns ? () => ({ sessionId: this.session.id, root: this.root, channel: this.channel, mode: this.perms.effectiveMode(this.active?.mode) }) : undefined,
        hookUrl: (t) => `http://127.0.0.1:${HOOK_PORT}/hooks/${t.id}/${t.secret}`,
      }),
      ...(this.brief ? [briefTool(this.brief)] : []),
      ...(this.music?.tools(() => this.session.id) ?? []),
    ];
    this.setTools(o.extraTools ?? []);
  }

  get engines() { return this.registry.engines; }

  get perms() { return this.permsOf(this.session); }
  private permsOf(session: Session) { return this.approvals.of(session); }
  permissionsFor(session: Session) { return this.approvals.forSession(session); }

  get sessionKey() { return `${this.channel}:${this.session.id}`; }

  /** 后台用的模型（整理记忆）：默认的 Pi，没设就用第一家配好的 API */
  get brain(): Brain | undefined { return this.registry.backgroundBrain; }

  /** 后台问一句，不带工具：有 API 就用 API，没有就用这个人现在用的 Codex 或 Claude */
  async ask(system: string, text: string): Promise<string> {
    const brain = this.brain;
    if (brain) return askBrain(brain, system, text);
    const id = [this.engineFor(), this.defaultEngine, ...Object.keys(this.engines)].find((e) => this.engines[e]);
    if (!id) throw new Error("还没有可用的 AI");
    const cwd = join(this.dataDir, "workspaces", "background");
    mkdirSync(cwd, { recursive: true });
    return askEngine(this.engines[id]!, { system, text, cwd, choice: { model: this.choiceOf(id).model } });
  }

  /** 这个会话现在用的 Pi 模型；会话不在 Pi 上就是 undefined */
  brainOf(session = this.session): Brain | undefined {
    const engine = this.engineFor(session);
    return this.registry.brainFor(engine, this.choiceOf(engine, session).model);
  }

  settingsOf(session = this.session) { return compactionSettings(this.brainOf(session) ?? this.brain); }
  labelOf(engine: EngineId) { return this.registry.labelOf(engine); }

  /** 换掉一个引擎实例；旧的停掉，模型列表重新读 */
  setInstance(id: EngineId, instance: ProviderInstance | undefined) { this.registry.setInstance(id, instance); }

  /** 这个引擎正在跑一轮，或者有消息排着队等它 */
  engineBusy(id: EngineId) {
    return (this.busy && (this.active?.engine ?? this.engineFor()) === id) || !!this.turns?.pending().some((row) => row.engine === id);
  }

  /** 换一个 Pi 实例接的模型；传 undefined 表示没配置，这个引擎跟着下线 */
  setPi(id: EngineId, provider: PiProvider | undefined) {
    this.registry.setPi(id, provider);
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
    return this.delegation ? [...tools, this.delegation.tool(turn)] : tools;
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
      bridged: hiddenTools(this.selectedTools(session)).length > 0, brief: !!this.brief, music: !!this.music,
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
      part({ id: "recall", label: "召回", text: "按问题和当前资料从主题、归档和其他会话中检索。短追问可沿用同一会话之前的话题。" }, true),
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
        threadId: session.id, cwd, agents: this.agents.lease(session.id), system: this.systemFor(session), model: (await this.registry.choiceForTurn(engineId, session)).model,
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
          db.record(turn.turnId, e.type, { id: e.id, answer: e.answer }, this.approvals.pending.length ? "approval" : "running");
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
    const admission = this.admitSend(session.id, sendId, engine, mode, !!due || !!o.origin, text.includes(selectionMarker) ? "queue" : o.followUp);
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
      if (outcome === "refused") this.inbox.poke(); else this.music?.heard?.(live.sessionId);
      this.refresh();
    }).finally(() => live.steers.delete(pending));
    live.steers.add(pending);
  }

  /** 回答权限确认；id 不存在（已经答过）返回 false */
  answer(id: string, a: Answer): boolean { return this.approvals.answer(id, a); }
  get pendingApprovals(): Approval[] { return this.approvals.pending; }

  engineFor(session = this.session): EngineId {
    // 旧会话可能记着已经去掉的引擎（比如 pi-rpc），那就回到默认引擎
    const engine = session.execution?.engine;
    return driverOf(engine) ? engine! : this.defaultEngine;
  }

  hasPending(session: Session) {
    return !!this.turns?.hasPending(session.id) || (this.busy && this.session.id === session.id) || this.inbox.pending.some((event) =>
      event.session?.id === session.id);
  }

  get engineChoices() { return this.registry.choices; }
  choiceOf(engine: EngineId, session = this.session): EngineChoice { return this.registry.choiceOf(engine, session); }
  listEngineModels(engine: EngineId): Promise<EngineModel[]> { return this.registry.listModels(engine); }
  /** null 清掉这一项回到默认，undefined 不动 */
  setEngineChoice(engine: EngineId, change: ChoiceChange, session = this.session) {
    this.registry.setChoice(engine, change, session);
    this.emit({ type: "state" });
  }

  setEngine(value: unknown, session = this.session) {
    const engine = engineId(value);
    if (engine === this.engineFor(session)) return;
    if (!this.engines[engine]) throw new Error(`${this.labelOf(engine)} 未安装或未配置`);
    if (this.hasPending(session)) throw new Error("等这段会话处理完再切换执行引擎");
    session.setExecution(engine);
    if (session === this.session) this.resetContext();
    this.emit({ type: "state" });
    void this.prepare(session);
  }

  shutdown() {
    this.hindsight?.close();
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
    this.approvals.denyAll();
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
    this.resetContext();
  }
  /** 下一轮重新放记忆和技能目录 */
  private resetContext() { this.injector.reset(); this.skillInjector.reset(); }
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
    this.capture.forget(`${this.channel}:${id}`);
    this.review.forget(id);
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
    return this.capture.status(`${this.channel}:${session.id}`);
  }

  /** 正在回复时不整理记忆 */
  async captureQuiet(now?: number, quietMs?: number) {
    if (!this.busy) await this.capture.run(now, quietMs);
    if (!this.busy) await this.review.run(now, quietMs);
  }

  checkTasks(now = new Date()) {
    void this.captureQuiet(now.getTime());
    if (this.inbox.isClosed && this.turns) return;
    // 启动后头半分钟应用可能还没连上
    if (!this.busy && this.ticks > 6) void this.brief?.tick(now);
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
          this.approvals.perSession = true;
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
      if (r.status === "done") this.resetContext(); // 摘要里不一定有记忆，下一轮重新放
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
      this.skillEvents = [];
      const t0 = Date.now();
      const execution = session.execution;
      const cwd = this.pinWorkspace(session);
      const perms = this.perms;
      const mode = perms.effectiveMode(claim?.mode);
      const adapter = instance.adapter;
      const turnId = claim?.turnId ?? randomUUID();
      await this.agents.ready;
      const agentsTurn = this.agentsTurn(session.id, turnId, engineId, mode, origin);
      const mount = this.agents.mint(agentsTurn);
      token = mount.token;
      this.liveTurnId = turnId;
      this.liveRoot = agentsTurn.rootId;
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
          case "content.delta": this.emit(e.streamKind === "reasoning" ? { type: "thinking", delta: e.delta } : { type: "text", delta: e.delta, ...(e.replace && { replace: true as const }) }); break;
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
          case "request.opened": void this.approvals.resolveEngineRequest(adapter, e, { session: this.session, ceiling: claim?.mode, signal: controller.signal }); break;
          case "runtime.retry": this.emit({ type: "status", label: e.message }); break;
          case "turn.completed": completed.resolve(e); break;
        }
      });
      const study = this.channel === "desktop" && kind === "user" && user.includes(selectionMarker);
      const open = this.music?.open(session.id);
      const service = this.hindsight;
      const direct = service && kind === "user" && !origin && !due && this.extract ? memoryInput(user) : undefined;
      if (study || direct) this.emit({ type:"status", label:study ? "读取引用资料" : "查找相关记忆" });
      const [images, choice, remote] = await Promise.all([
        study ? studyImages(this.dataDir, session.id, user) : [],
        this.registry.choiceForTurn(engineId, session),
        direct ? service?.recall(direct, controller.signal) : undefined,
      ]);
      if (controller.signal.aborted) { finish("cancelled"); return; }
      const local = kind === "user"
        ? recall(this.memory, localQuery(user, history, open), () => conversationDocs(this.conversations(), session.id))
        : undefined;
      const recalled = [local, remote].filter(Boolean).join("\n\n") || undefined;
      if (study || direct) this.emit({ type:"status", label:"等待回复" });
      const started = await adapter.sendTurn({
        ...(images.length && { images }),
        threadId: session.id, text: user, system: this.systemFor(session, engineId) + (study ? "\n" + studyGuidance : ""), ...choice, history, cwd, approvalMode: mode, agents: mount,
        resumeCursor: execution?.engine === engineId && execution.workspace === cwd ? execution.cursor : undefined,
        context: turnContext({ now: new Date(), memory: this.injector.next(), skills: this.skillInjector.next(), open, recalled }),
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
      if (direct && service && service === this.hindsight && stop === "done" && !this.stopping) {
        void service.retain(direct, turnId).then(() => { if (!this.stopping) this.emit({type:"state"}); });
      }
      // 定时任务那一轮没有用户的话；这一轮已经用工具记过东西也不排，免得重复
      if (kind === "user" && this.brain && this.extract && stop === "done" && !this.memEvents.some((e) => e.via === "tool" && e.type !== "rejected")) {
        // 这一轮里的插话也可能包含用户明确说过的偏好。
        const spoken = [user, ...userTextsOf(messages.slice(1))].map(questionOf).filter(Boolean).join("\n");
        if (spoken) this.capture.add(this.sessionKey, { user: spoken, reply: fold.reply });
      }
      for (const event of this.memEvents) this.emit({ type: "memory", event });
      if (this.skillEvents.length) this.review.forget(session.id); // 自己刚记过，从头攒
      else if (kind === "user" && this.extract && stop === "done") this.review.add(session.id, messages, fold.reply);
      for (const event of this.skillEvents) this.emit({ type: "skill", event });
      if (origin) this.delegation?.finish(session.id, stop === "done", stop === "done" ? fold.reply : done.error ?? stop);
    } catch (error) {
      if (claim?.origin) this.delegation?.finish(claim.sessionId, false, errText(error));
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
      this.approvals.denyAll();
      this.busy = false;
      this.emit({ type: "state" });
    }
  }

  /** 这一轮在 agents 服务里的身份；没有委派的界面（命令行）里，每一轮自己就是根 */
  private agentsTurn(sessionId: string, turnId: string, engine: EngineId, mode: Mode, origin?: Origin): AgentsTurn {
    return this.delegation?.place(sessionId, turnId, engine, mode, origin) ?? { sessionId, turnId, rootId: turnId, depth: 0, engine, mode };
  }

  private openChild(turn: AgentsTurn): Session {
    const parent = this.getSession(turn.sessionId);
    const child = this.store.create(this.brain?.model.id);
    child.setExecution(turn.engine);
    child.setMcpSelection(parent.mcpSelection);
    child.setChoice(turn.engine, this.choiceOf(turn.engine, parent));
    this.sessions.set(child.id, child);
    this.permissionsFor(child).mode = this.permissionsFor(parent).mode;
    return child;
  }

  // ── 给界面看的（实现在 views.ts）─────────────────────────────────

  sessionList(limit = 30) { return sessionList(this.store, { current: this.session, limit, hideDrafts: this.draftSessions }); }
  conversations(): Conversation[] { return conversations(this.store, this.session); }
  history(session = this.session): HistoryItem[] { return history(session); }
  get facts(): readonly Fact[] { return this.memory.facts; }
}
