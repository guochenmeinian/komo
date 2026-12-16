/**
 * 委派和它的预算，照 OpenMausBot 的 runtime-coordinator.ts 与 runtime/types.ts 的 Limits。
 *
 *   根        人发起的那一轮。它委派出去的活、活的结果回来的那一轮、子任务再委派的活，都挂在同一个根下
 *   节点      一次委派：在一个新会话里跑，结果回到发起它的会话，那个会话接着跑一轮
 *   预算      深度、自上次有进展以来的委派次数和执行次数、整棵树的总执行次数、连续失败次数；有活做完就算进展
 *   停止      人停掉树里任何一轮，整棵树停下：没开始的活撤回，之后的委派一律拒绝，结果不再回传
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EngineId } from "../shared/engine-id.js";
import type { Mode } from "../tools/permission.js";

export interface Limits {
  /** 子任务离根最多几层 */
  depth: number;
  /** 自上次有进展以来最多委派几次 */
  requests: number;
  /** 自上次有进展以来最多跑几轮（委派出去的和结果回来的都算） */
  executions: number;
  /** 一棵树最多跑几轮；有进展也不恢复 */
  totalExecutions: number;
  /** 连续几次委派失败、中间没有一次做完，就停掉整棵树 */
  failedInARow: number;
}

export const DEFAULT_LIMITS: Limits = { depth: 4, requests: 24, executions: 48, totalExecutions: 300, failedInARow: 5 };

export type AssignmentStatus = "running" | "completed" | "failed" | "cancelled";
export interface Assignment {
  id: string;
  rootId: string;
  parentSession: string;
  depth: number;
  session: string;
  engine: EngineId;
  mode: Mode;
  brief: string;
  doneWhen: string | null;
  status: AssignmentStatus;
  result: string | null;
}

/** 发起委派的这一轮在树里的位置 */
export interface Requester { sessionId: string; rootId: string; depth: number; engine: EngineId; mode: Mode }

export class Refusal extends Error {}

const DEPTH = (limit: number) => `This work is already ${limit} hand-offs deep, the most one request may go. Do it yourself in this turn, or finish with what you have and say what is left undone.`;
const BUDGET = (limit: number) => `This request reached its limit of ${limit} hand-offs since any work last came back, so this one was not sent. The limit belongs to the request: nobody can reset it, the person included, so don't ask them to, and don't send it another way. If work is still out, end your turn: each result that comes back renews the limit and resumes you. If nothing is out, finish with what you have and say what is left undone.`;
const TOTAL = (limit: number) => `This request has started ${limit} turns in all, the most one request may take, so this one was not sent. Nobody can reset that, the person included, so don't ask them to, and don't send it another way. Finish with what you have and say what is left undone.`;
const STOPPED = "The person stopped this request. Its work isn't handed out again until the person asks again: tell them what you still wanted done, and don't send it another way.";
const FAILING = (limit: number) => `${limit} hand-offs of this request failed in a row, so the request was stopped. Finish with what you have and say what went wrong.`;

export class Coordinator {
  constructor(private readonly db: DatabaseSync, private readonly limits: Limits = DEFAULT_LIMITS) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS roots (
        rootId TEXT PRIMARY KEY, session TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0, executions INTEGER NOT NULL DEFAULT 0, totalExecutions INTEGER NOT NULL DEFAULT 0,
        failedInARow INTEGER NOT NULL DEFAULT 0, stoppedAt INTEGER, stopReason TEXT
      );
      CREATE TABLE IF NOT EXISTS assignments (
        id TEXT PRIMARY KEY, rootId TEXT NOT NULL, parentSession TEXT NOT NULL, depth INTEGER NOT NULL,
        session TEXT NOT NULL, engine TEXT NOT NULL, mode TEXT NOT NULL, brief TEXT NOT NULL, doneWhen TEXT,
        status TEXT NOT NULL, result TEXT, at INTEGER NOT NULL, settledAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS assignments_by_root ON assignments(rootId);
    `);
  }

  private write<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const r = fn(); this.db.exec("COMMIT"); return r; } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  private root(rootId: string, session: string) {
    this.db.prepare("INSERT OR IGNORE INTO roots (rootId, session) VALUES (?, ?)").run(rootId, session);
    return this.db.prepare("SELECT * FROM roots WHERE rootId=?").get(rootId) as {
      requests: number; executions: number; totalExecutions: number; failedInARow: number; stoppedAt: number | null; stopReason: string | null;
    };
  }

  get(id: string) { return this.db.prepare("SELECT * FROM assignments WHERE id=?").get(id) as Assignment | undefined; }
  /** 这个会话是哪次委派开出来的 */
  forSession(session: string) { return this.db.prepare("SELECT * FROM assignments WHERE session=?").get(session) as Assignment | undefined; }
  /** 这个会话委派出去、还没回来的活 */
  outstanding(session: string) { return (this.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE parentSession=? AND status='running'").get(session) as { n: number }).n; }
  list(rootId: string) { return this.db.prepare("SELECT * FROM assignments WHERE rootId=? ORDER BY at").all(rootId) as unknown as Assignment[]; }

  /** 记下一次委派并占用预算；超了就抛 Refusal，文字直接交回模型。session 由调用方建好 */
  assign(from: Requester, brief: string, doneWhen: string | undefined, session: () => string): Assignment {
    return this.write(() => {
      const root = this.root(from.rootId, from.sessionId);
      if (root.stoppedAt) throw new Refusal(root.stopReason === "failing" ? FAILING(this.limits.failedInARow) : STOPPED);
      if (from.depth + 1 > this.limits.depth) throw new Refusal(DEPTH(this.limits.depth));
      if (root.totalExecutions >= this.limits.totalExecutions) throw new Refusal(TOTAL(this.limits.totalExecutions));
      if (root.requests >= this.limits.requests || root.executions >= this.limits.executions) {
        throw new Refusal(BUDGET(root.requests >= this.limits.requests ? this.limits.requests : this.limits.executions));
      }
      const assignment: Assignment = {
        id: `a${randomUUID().slice(0, 8)}`, rootId: from.rootId, parentSession: from.sessionId, depth: from.depth + 1,
        session: session(), engine: from.engine, mode: from.mode, brief, doneWhen: doneWhen ?? null, status: "running", result: null,
      };
      this.db.prepare("INSERT INTO assignments (id,rootId,parentSession,depth,session,engine,mode,brief,doneWhen,status,at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(assignment.id, assignment.rootId, assignment.parentSession, assignment.depth, assignment.session, assignment.engine, assignment.mode,
          assignment.brief, assignment.doneWhen, assignment.status, Date.now());
      this.db.prepare("UPDATE roots SET requests=requests+1, executions=executions+1, totalExecutions=totalExecutions+1 WHERE rootId=?").run(from.rootId);
      return assignment;
    });
  }

  /**
   * 委派出去的那一轮结束：做完算进展，恢复预算；失败累计，连续失败到上限就停掉整棵树。
   * 返回要回传给发起会话的那条消息；树已经停了就不回传。
   */
  settle(id: string, ok: boolean, text: string): { assignment: Assignment; deliver?: string; stopped?: string[] } {
    return this.write(() => {
      const a = this.get(id);
      if (!a) throw new Error(`没有这个委派：${id}`);
      if (a.status !== "running") return { assignment: a };
      const status: AssignmentStatus = ok ? "completed" : "failed";
      this.db.prepare("UPDATE assignments SET status=?, result=?, settledAt=? WHERE id=?").run(status, text, Date.now(), id);
      const root = this.root(a.rootId, a.parentSession);
      if (root.stoppedAt) return { assignment: { ...a, status, result: text } };
      if (ok) this.db.prepare("UPDATE roots SET requests=0, executions=0, failedInARow=0 WHERE rootId=?").run(a.rootId);
      else this.db.prepare("UPDATE roots SET failedInARow=failedInARow+1 WHERE rootId=?").run(a.rootId);
      this.db.prepare("UPDATE roots SET executions=executions+1, totalExecutions=totalExecutions+1 WHERE rootId=?").run(a.rootId);
      let stopped: string[] | undefined;
      if (!ok && root.failedInARow + 1 >= this.limits.failedInARow) stopped = this.stopLocked(a.rootId, "failing");
      const body = text.trim() || (ok ? "(no reply)" : "(failed without a message)");
      const deliver = `[assignment ${a.id} ${status}] ${a.brief.split("\n")[0].slice(0, 80)}\n${body}${stopped ? `\n\n${FAILING(this.limits.failedInARow)}` : ""}`;
      return { assignment: { ...a, status, result: text }, deliver, stopped };
    });
  }

  /** 人停掉了树里的一轮：整棵树停下，返回还在跑的委派，调用方去撤回它们排着的消息 */
  stop(rootId: string, session: string) {
    return this.write(() => { this.root(rootId, session); return this.stopLocked(rootId, "person"); });
  }

  private stopLocked(rootId: string, reason: "person" | "failing") {
    this.db.prepare("UPDATE roots SET stoppedAt=?, stopReason=? WHERE rootId=? AND stoppedAt IS NULL").run(Date.now(), reason, rootId);
    const running = (this.db.prepare("SELECT id FROM assignments WHERE rootId=? AND status='running'").all(rootId) as { id: string }[]).map((r) => r.id);
    this.db.prepare("UPDATE assignments SET status='cancelled', settledAt=? WHERE rootId=? AND status='running'").run(Date.now(), rootId);
    return running;
  }

  budget(rootId: string) {
    const root = this.db.prepare("SELECT * FROM roots WHERE rootId=?").get(rootId);
    return root ? { ...root } : undefined;
  }
}
