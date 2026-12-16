/**
 * 权限确认：每个会话一份权限状态（模式、这次会话里「一直允许」过的），和还在等人回答的确认。
 * 做不做由 tools/permission.ts 按模式判断；要问人时在这里排队，界面答了再往下走。
 */
import { randomUUID } from "node:crypto";
import type { ProviderAdapter, RuntimeEvent } from "../engines/contract.js";
import { Permissions, type Answer, type Mode } from "../tools/permission.js";
import type { AppEvent, Approval } from "./events.js";
import type { Session } from "./session.js";

export class Approvals {
  private readonly shared: Permissions;
  private readonly bySession = new WeakMap<Session, Permissions>();
  private readonly waiting = new Map<string, { approval: Approval; resolve: (a: Answer) => void }>();

  /** perSession 为假时（命令行没有多会话）所有会话共用一份权限 */
  constructor(private readonly defaultMode: Mode, public perSession: boolean, private readonly emit: (e: AppEvent) => void) {
    this.shared = this.create();
  }

  private create() {
    return new Permissions(this.defaultMode, (req) => this.request({ tool: req.tool, args: req.args, risk: req.risk, mode: req.mode, itemId: req.itemId }));
  }

  of(session: Session) { return this.perSession ? this.forSession(session) : this.shared; }

  forSession(session: Session) {
    let permissions = this.bySession.get(session);
    if (!permissions) {
      permissions = this.create();
      this.bySession.set(session, permissions);
    }
    return permissions;
  }

  get pending(): Approval[] { return [...this.waiting.values()].map((p) => p.approval); }

  private request(details: Omit<Approval, "id">) {
    const approval: Approval = { ...details, id: randomUUID() };
    return new Promise<Answer>((resolve) => {
      this.waiting.set(approval.id, { approval, resolve });
      this.emit({ type: "approval", ...approval });
    });
  }

  answer(id: string, a: Answer): boolean {
    const p = this.waiting.get(id);
    if (!p) return false;
    if (p.approval.once && a === "a") a = "y";
    this.waiting.delete(id);
    try { this.emit({ type: "approval_done", id, answer: a }); }
    catch (error) { p.resolve("n"); throw error; }
    p.resolve(a);
    return true;
  }

  /** 一轮停下或结束时，没人答的都当拒绝 */
  denyAll() { for (const { id } of this.pending) this.answer(id, "n"); }

  /** 引擎问能不能做：沙盒扩权每次问人；其余按会话的权限模式，可能直接放行 */
  async resolveEngineRequest(adapter: ProviderAdapter, e: Extract<RuntimeEvent, { type: "request.opened" }>, o: { session: Session; ceiling?: Mode; signal: AbortSignal }) {
    const itemId = e.itemId ?? e.requestId;
    let allowed = false;
    try {
      if (!o.signal.aborted) {
        allowed = e.requiresExplicitApproval
          ? await this.request({ tool: e.tool, args: e.input, risk: e.risk, mode: "ask", itemId, once: true }) !== "n"
          : (await this.of(o.session).decide(e.tool, e.risk, e.input, itemId, o.ceiling)).allowed;
      }
    } finally {
      await adapter.respondToRequest(e.threadId, e.requestId!, { behavior: allowed && !o.signal.aborted ? "allow" : "deny" });
    }
  }
}
