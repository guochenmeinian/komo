/**
 * 引擎契约，形状和名字照 OpenMausBot 的 server/contracts.ts 与 runtime-events.ts：Driver → Instance → Adapter，
 * sendTurn 立刻返回 turnId，之后的一切都走 onEvent 的 RuntimeEvent 流，每一轮必须以 turn.completed 结束。
 *
 *   提问      引擎要做有风险的事时发 request.opened，App 决定放行还是问人，再调 respondToRequest
 *   续接      引擎发 session.started{sessionId}，App 存成 resumeCursor，下一轮原样传回
 *   插话      steer 把一条消息插进正在跑的这一轮；消息进入模型上下文时引擎发 item.completed{itemType:"user_message"}
 *   工具      SendTurnInput.agents 是 komo 自己的工具服务（agents MCP），每个引擎都挂上它
 */
import type { Message } from "@earendil-works/pi-ai";
import type { DriverKind, EngineId } from "../shared/engine-id.js";
import type { Mode, Risk } from "../tools/permission.js";
import type { AgentsMount } from "../mcp/agents/protocol.js";

export type ThreadId = string;
export type TurnId = string;

export interface RuntimeEventBase {
  eventId: string;
  provider: EngineId;
  threadId: ThreadId;
  createdAt: string;
  turnId?: TurnId;
  itemId?: string;
  requestId?: string;
  /** Pi 自己的原始消息，App 原样存进会话；外部引擎不带 */
  raw?: { source: "pi"; payload: Message };
}

export interface TurnUsage { input: number; cacheRead: number; output: number }

export type RuntimeEvent = RuntimeEventBase & (
  | { type: "session.started"; sessionId: string | null; rebuilt?: boolean }
  | { type: "turn.started" }
  | { type: "content.delta"; streamKind: "assistant_text" | "reasoning"; delta: string; replace?: true }
  | { type: "item.started"; itemType: "tool"; title: string; input: unknown }
  | { type: "item.updated"; itemType: "tool"; status: "running" }
  | { type: "item.completed"; itemType: "tool"; ok: boolean; output: string }
  | { type: "item.completed"; itemType: "assistant_text"; text: string }
  | { type: "item.completed"; itemType: "user_message"; text: string }
  | {
      type: "request.opened";
      requestType: "permission";
      tool: string;
      input: unknown;
      risk: Risk;
      /** 引擎自己的沙盒要扩权（Codex 的命令和改文件、Claude 的 Bash 和写文件）：不按模式自动放行，每次问人，只放行这一次 */
      requiresExplicitApproval?: boolean;
    }
  | { type: "request.resolved"; behavior: "allow" | "deny"; source: "user" | "auto" | "system" }
  | { type: "thread.token-usage.updated"; input: number; output: number; cachedInput: number }
  | {
      type: "turn.completed";
      ok: boolean;
      stopReason: "done" | "max_steps" | "error" | "interrupted";
      usage: TurnUsage;
      /** 这一轮 Langfuse trace 的 id */
      traceId?: string;
      error?: string;
    }
  | { type: "runtime.error"; message: string }
  /** 引擎自己在重试（多半是网络），这一轮还没结束 */
  | { type: "runtime.retry"; message: string }
);

export type RuntimeEventListener = (event: RuntimeEvent) => void;
export type SteerOutcome = "steered" | "refused" | "indeterminate";

export interface SendTurnInput {
  /** Wire-only projection. The transcript retains the original selection. */
  modelText?: string;
  threadId: ThreadId;
  /** 这一轮的用户消息，不含 context */
  text: string;
  /** 可变段：时间和变了的记忆，拼在用户消息前面 */
  context?: string;
  /** 稳定段：系统提示词 */
  system: string;
  /** 用户在界面上给这个引擎选的模型；不给就用引擎自己的默认 */
  model?: string;
  /** 推理强度（low…max）；不给就用模型的默认 */
  effort?: string;
  /** true 走快速档（Codex 的 priority），false 标准档，不给跟着模型默认 */
  fast?: boolean;
  /** komo 会话里已有的消息：Pi 接着跑；外部引擎没有续接编号时取最近几条当背景 */
  history: Message[];
  images?: { path: string; data: string }[];
  resumeCursor?: string;
  cwd: string;
  /** 这一轮的权限上限；request.opened 由 App 按它放行 */
  approvalMode: Mode;
  agents?: AgentsMount;
  /** 后台问一句：不给任何工具，不留下原生会话 */
  textOnly?: boolean;
  traceSession?: string;
  metadata?: Record<string, string | number>;
  tags?: string[];
}

export interface TurnStartResult { turnId: TurnId }

/** 用户给一个外部引擎选的设置 */
export interface EngineChoice { model?: string; effort?: string; fast?: boolean }

/** 引擎能用的一个模型，给界面的模型菜单 */
export interface EngineModel { id: string; label: string; description?: string; isDefault?: boolean; efforts?: string[]; defaultEffort?: string; fastTier?: boolean; fastByDefault?: boolean }

/** 预热要的东西：进程从哪个目录、带哪个挂载启动，续接哪个原生会话 */
export type PrepareInput = Pick<SendTurnInput, "threadId" | "cwd" | "agents" | "resumeCursor" | "system" | "model">;

export interface ProviderAdapter {
  readonly provider: EngineId;
  readonly capabilities: {
    /** 能挂上 SendTurnInput.agents */
    agentsMcp: boolean;
    /** 续接编号指向引擎自己保存的会话（Codex 线程、Claude 会话）；Pi 每轮从 history 接着跑 */
    nativeSessions: boolean;
  };
  sendTurn(input: SendTurnInput): Promise<TurnStartResult>;
  interruptTurn(threadId: ThreadId, turnId?: TurnId): Promise<void>;
  respondToRequest(threadId: ThreadId, requestId: string, decision: { behavior: "allow" | "deny" }): Promise<void>;
  steer?(threadId: ThreadId, text: string): Promise<SteerOutcome>;
  /** 会话打开时先把引擎进程和原生会话准备好，第一轮不用等冷启动；失败不影响之后的 sendTurn */
  prepare?(input: PrepareInput): Promise<void>;
  /** 这个引擎当前账号能选的模型 */
  listModels?(): Promise<EngineModel[]>;
  hasSession(threadId: ThreadId): boolean;
  stopAll(): Promise<void>;
  onEvent(listener: RuntimeEventListener): () => void;
}

export interface ProviderInstance {
  readonly instanceId: EngineId;
  readonly driverKind: DriverKind;
  readonly displayName: string;
  readonly adapter: ProviderAdapter;
  dispose(): Promise<void>;
}

export interface ProviderDriver<Config> {
  readonly driverKind: DriverKind;
  readonly metadata: { displayName: string };
  create(config: Config): ProviderInstance;
}
