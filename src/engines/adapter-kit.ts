import { randomUUID } from "node:crypto";
import type { EngineId } from "../shared/engine-id.js";
import type { Risk } from "../tools/permission.js";
import type { RuntimeEvent, RuntimeEventListener, SteerOutcome, ThreadId, TurnId, TurnUsage } from "./contract.js";

type Payload<E = RuntimeEvent> = E extends RuntimeEvent ? Omit<E, "eventId" | "provider" | "threadId" | "createdAt" | "turnId"> : never;
export type StopReason = Extract<RuntimeEvent, { type: "turn.completed" }>["stopReason"];
export interface PermissionAsk { tool: string; input: unknown; risk: Risk; itemId?: string; requiresExplicitApproval?: boolean }

export const noUsage = (): TurnUsage => ({ input: 0, cacheRead: 0, output: 0 });
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export class EventHub {
  private readonly listeners = new Set<RuntimeEventListener>();
  constructor(readonly provider: EngineId) {}
  on(listener: RuntimeEventListener) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  emit(threadId: ThreadId, turnId: TurnId | undefined, payload: Payload) {
    const event = { eventId: randomUUID(), provider: this.provider, threadId, createdAt: new Date().toISOString(), ...(turnId && { turnId }), ...payload } as RuntimeEvent;
    for (const listener of this.listeners) listener(event);
  }
}

/** 一个线程上正在跑的一轮：等待中的提问、插话入口、停止信号。complete 先让出线程再发 turn.completed */
export class LiveTurn {
  readonly turnId: TurnId = randomUUID();
  readonly controller = new AbortController();
  private readonly requests = new Map<string, (behavior: "allow" | "deny", source: "user" | "system") => void>();
  private completed = false;
  steer?: (text: string) => Promise<SteerOutcome>;

  constructor(private readonly hub: EventHub, readonly threadId: ThreadId, private readonly release: () => void) {}

  get signal() { return this.controller.signal; }
  get done() { return this.completed; }

  emit(payload: Payload) { this.hub.emit(this.threadId, this.turnId, payload); }

  /** 发 request.opened 并等 App 回答；这一轮停了就按拒绝 */
  ask(requestId: string, { itemId, ...request }: PermissionAsk) {
    if (this.signal.aborted || this.completed) return Promise.resolve<"allow" | "deny">("deny");
    return new Promise<"allow" | "deny">((resolve) => {
      const deny = () => settle("deny", "system");
      const settle = (behavior: "allow" | "deny", source: "user" | "system") => {
        if (!this.requests.delete(requestId)) return;
        this.signal.removeEventListener("abort", deny);
        this.hub.emit(this.threadId, this.turnId, { type: "request.resolved", requestId, ...(itemId && { itemId }), behavior, source });
        resolve(behavior);
      };
      this.requests.set(requestId, settle);
      this.signal.addEventListener("abort", deny, { once: true });
      this.emit({ type: "request.opened", requestId, ...(itemId && { itemId }), requestType: "permission", ...request });
    });
  }

  respond(requestId: string, behavior: "allow" | "deny") {
    const settle = this.requests.get(requestId);
    settle?.(behavior, "user");
    return !!settle;
  }

  complete(stopReason: StopReason, usage: TurnUsage, extra: { error?: string; traceId?: string } = {}) {
    if (this.completed) return;
    this.completed = true;
    for (const settle of [...this.requests.values()]) settle("deny", "system");
    this.release();
    this.emit({ type: "turn.completed", ok: stopReason === "done", stopReason, usage, ...extra });
  }
}

/** 每个线程同一时间只有一轮；sendTurn 在下一个事件循环里开始跑，App 先拿到 turnId 再收事件 */
export class TurnTable {
  private readonly live = new Map<ThreadId, LiveTurn>();
  constructor(readonly hub: EventHub) {}

  start(threadId: ThreadId, run: (turn: LiveTurn) => Promise<void>) {
    if (this.live.has(threadId)) throw new Error("这个会话已有一轮在跑");
    const turn: LiveTurn = new LiveTurn(this.hub, threadId, () => { if (this.live.get(threadId) === turn) this.live.delete(threadId); });
    this.live.set(threadId, turn);
    setImmediate(() => {
      run(turn).then(
        () => turn.complete(turn.signal.aborted ? "interrupted" : "error", noUsage(), { error: "引擎没有结束这一轮" }),
        (error) => {
          if (!turn.done && !turn.signal.aborted) turn.emit({ type: "runtime.error", message: errorText(error) });
          turn.complete(turn.signal.aborted ? "interrupted" : "error", noUsage(), { error: errorText(error) });
        });
    });
    return { turnId: turn.turnId };
  }

  get(threadId: ThreadId, turnId?: TurnId) {
    const turn = this.live.get(threadId);
    return turn && (!turnId || turn.turnId === turnId) ? turn : undefined;
  }

  has(threadId: ThreadId) { return this.live.has(threadId); }

  async interrupt(threadId: ThreadId, turnId?: TurnId) { this.get(threadId, turnId)?.controller.abort(); }

  async respond(threadId: ThreadId, requestId: string, behavior: "allow" | "deny") { this.get(threadId)?.respond(requestId, behavior); }

  async steer(threadId: ThreadId, text: string): Promise<SteerOutcome> {
    const turn = this.live.get(threadId);
    if (!turn?.steer || turn.signal.aborted || turn.done) return "refused";
    return turn.steer(text);
  }

  async stopAll() { for (const turn of this.live.values()) turn.controller.abort(); }
}

