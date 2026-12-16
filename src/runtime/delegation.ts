/**
 * 委派：模型用 delegate 工具开一个新会话去做一件独立的事，做完的结果作为新消息送回来。
 * 深度、次数、预算由 coordinator.ts 管；这里负责把它接到会话和队列上。
 */
import { Type } from "@earendil-works/pi-ai";
import type { AgentsTurn } from "../mcp/agents/host.js";
import type { EngineId } from "../shared/engine-id.js";
import { errText } from "../shared/errors.js";
import type { Mode } from "../tools/permission.js";
import { defineTool, type ToolDef } from "../tools/tool.js";
import { Refusal, type Coordinator } from "./coordinator.js";
import type { AppEvent } from "./events.js";
import type { Session } from "./session.js";
import type { Origin, TurnStore } from "./turn-store.js";

/** 委派要用到的、App 管着的几件事 */
export interface DelegationHost {
  getSession(id: string): Session;
  /** 给这一轮开一个子会话，沿用它的引擎、模型和权限模式 */
  openChild(turn: AgentsTurn): Session;
  submit(text: string, session: Session, sendId: string, due: undefined, o: { origin: Origin; mode: Mode }): unknown;
  emit(e: AppEvent): void;
}

export class Delegation {
  constructor(private readonly coordinator: Coordinator, private readonly turns: TurnStore, private readonly host: DelegationHost) {}

  /** agents 服务里这一轮能做什么：会话、根请求、委派深度。人发起的一轮自己是根 */
  place(sessionId: string, turnId: string, engine: EngineId, mode: Mode, origin?: Origin): AgentsTurn {
    const a = origin && this.coordinator.get(origin.assignmentId);
    if (!a) return { sessionId, turnId, rootId: turnId, depth: 0, engine, mode };
    return { sessionId, turnId, rootId: a.rootId, depth: origin!.kind === "assignment" ? a.depth : a.depth - 1, engine, mode };
  }

  /** 每一轮自己的 delegate：知道这一轮在树里的位置 */
  tool(turn?: AgentsTurn): ToolDef {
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
            const a = this.coordinator.assign({ sessionId: turn.sessionId, rootId: turn.rootId, depth: turn.depth, engine: turn.engine, mode: turn.mode }, task, done_when, () => {
              child = this.host.openChild(turn);
              return child.id;
            });
            const brief = `[assignment ${a.id} from conversation ${turn.sessionId}]\n${task}${done_when ? `\nDone when: ${done_when}` : ""}\n\n` +
              "Your final reply is returned to the requesting conversation automatically, so make it the complete result.";
            this.host.submit(brief, child!, `assign:${a.id}`, undefined, { origin: { kind: "assignment", assignmentId: a.id }, mode: turn.mode });
            this.host.emit({ type: "state" });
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
  finish(sessionId: string, ok: boolean, text: string) {
    const { coordinator, turns, host } = this;
    const mine = coordinator.forSession(sessionId);
    if (!mine || mine.status !== "running" || (ok && coordinator.outstanding(sessionId))) return;
    const id = mine.id;
    const { assignment, deliver, stopped } = coordinator.settle(id, ok, text);
    if (stopped) turns.cancelOrigins(coordinator.list(assignment.rootId).map((a) => a.id));
    if (!deliver) return;
    try {
      host.submit(deliver, host.getSession(assignment.parentSession), `settle:${id}`, undefined, { origin: { kind: "settled", assignmentId: id }, mode: assignment.mode });
    } catch (error) {
      host.emit({ type: "error", message: `委派 ${id} 的结果没能送回：${errText(error)}` });
    }
  }
}
