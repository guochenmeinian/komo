import { randomUUID } from "node:crypto";
import { closeSync, openSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import type { DatabaseSync } from "node:sqlite";
import type { Channel } from "./events.js";
import type { EngineId } from "../shared/engine-id.js";
import type { Mode } from "../tools/permission.js";
import { MAX_MERGE } from "./inbox.js";
import type { Due } from "./schedule.js";

export type TurnState = "queued" | "running" | "approval" | "completed" | "failed" | "cancelled" | "interrupted";
/** 不是人此刻发的：委派出去的活（assignment），或者委派的结果回到发起的会话（settled） */
export type Origin = { kind: "assignment" | "settled"; assignmentId: string };
type Terminal = Exclude<TurnState, "queued" | "running" | "approval">;
export interface Submission {
  sessionId: string;
  sendId: string;
  text: string;
  engine: EngineId;
  mode: Mode;
  due?: Due;
  origin?: Origin;
}
interface Row extends Omit<Submission, "due" | "origin"> {
  seq: number;
  retrySeq: number | null;
  due: string | null;
  origin: string | null;
  at: number;
  turnId: string | null;
  state: TurnState;
  error: string | null;
}
export interface Claim extends Omit<Submission, "sendId"> {
  turnId: string;
  sendIds: string[];
  /** 合并发送时以最后一条消息的入队时间为准。 */
  receivedAt: number;
}
export class SendConflict extends Error {}

// Only adjacent, compatible messages may share a turn. Never join a stale follow-up to a new request.
function batch(rows: Row[], merge: boolean) {
  const first = rows[0];
  let count = 1;
  if (merge && !first.due && !first.origin && first.retrySeq == null) {
    for (; count < rows.length; count++) {
      const next = rows[count];
      const gap = next.at - rows[count - 1].at;
      if (next.due || next.origin || next.retrySeq != null || next.sessionId !== first.sessionId || next.engine !== first.engine ||
          next.mode !== first.mode || gap < 0 || gap > 120_000) break;
    }
  }
  return rows.slice(0, count);
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** The DB is the queue. A process may only dispatch after committing a claim. */
export class TurnStore {
  private readonly db: DatabaseSync;
  constructor(file: string, private readonly root: string, private readonly channel: Channel) {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    if (file !== ":memory:") closeSync(openSync(file, "a", 0o600));
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA busy_timeout=3000;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS sends (
        seq INTEGER PRIMARY KEY, root TEXT NOT NULL, channel TEXT NOT NULL,
        sessionId TEXT NOT NULL, sendId TEXT NOT NULL, text TEXT NOT NULL,
        engine TEXT NOT NULL, mode TEXT NOT NULL, at INTEGER NOT NULL, due TEXT,
        turnId TEXT, state TEXT NOT NULL DEFAULT 'queued', pid INTEGER, error TEXT,
        reviewed INTEGER NOT NULL DEFAULT 0,
        UNIQUE (root,channel,sessionId,sendId)
      );
      CREATE INDEX IF NOT EXISTS pending ON sends(root,channel,state,seq);
      CREATE INDEX IF NOT EXISTS by_turn ON sends(turnId);
      CREATE INDEX IF NOT EXISTS by_session ON sends(sessionId,state);
      CREATE INDEX IF NOT EXISTS active ON sends(root,state) WHERE state IN ('running','approval');
      CREATE TABLE IF NOT EXISTS turn_events (
        seq INTEGER PRIMARY KEY, turnId TEXT NOT NULL, at INTEGER NOT NULL,
        type TEXT NOT NULL, details TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS by_event ON turn_events(turnId,seq);
    `);
    const columns = this.db.prepare("PRAGMA table_info(sends)").all().map((c) => String(c.name));
    if (!columns.includes("origin")) this.db.exec("ALTER TABLE sends ADD COLUMN origin TEXT");
    if (!columns.includes("retrySeq")) this.db.exec("ALTER TABLE sends ADD COLUMN retrySeq INTEGER");
    this.write(() => { this.adoptMoved(); this.recover(); });
  }

  /** 项目文件夹挪过位置、旧路径留了软链接时，把旧路径名下的记录接过来，否则没处理的失败和排队消息会看不到 */
  private adoptMoved() {
    const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
    const here = real(this.root);
    if (!here) return;
    for (const { root } of this.db.prepare("SELECT DISTINCT root FROM sends WHERE root<>?").all(this.root)) {
      if (real(String(root)) === here) this.db.prepare("UPDATE OR IGNORE sends SET root=? WHERE root=?").run(this.root, String(root));
    }
  }

  private write<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private recover() {
    const owners = this.db.prepare("SELECT DISTINCT turnId,pid FROM sends WHERE root=? AND state IN ('running','approval')").all(this.root);
    let occupied = false;
    for (const { turnId, pid } of owners) {
      if (alive(Number(pid))) occupied = true;
      else this.complete(String(turnId), "interrupted", "运行进程已退出，操作可能已部分完成。");
    }
    return occupied;
  }

  /** 委派用同一个数据库记编排树 */
  get database() { return this.db; }

  accept(input: Submission) {
    const { sessionId, sendId, text, engine, mode, due, origin } = input;
    if (!due && !/^[\w.:-]{1,128}$/.test(sendId)) throw new Error("无效的发送编号");
    return this.write(() => {
      const key = [this.root, this.channel, sessionId, sendId];
      const previous = this.db.prepare("SELECT text,state,turnId FROM sends WHERE root=? AND channel=? AND sessionId=? AND sendId=?").get(...key);
      if (previous && !due && previous.text !== text) throw new SendConflict("这个发送编号已用于另一条消息");
      if (!previous) {
        this.db.prepare("INSERT INTO sends (root,channel,sessionId,sendId,text,engine,mode,at,due,origin) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .run(...key, text, engine, mode, Date.now(), due ? JSON.stringify(due) : null, origin ? JSON.stringify(origin) : null);
      }
      return { sessionId, sendId, duplicate: !!previous, state: (previous?.state ?? "queued") as TurnState, turnId: previous?.turnId == null ? null : String(previous.turnId) };
    });
  }

  pending() {
    return this.db.prepare("SELECT * FROM sends WHERE root=? AND channel=? AND state='queued' ORDER BY COALESCE(retrySeq,seq),seq")
      .all(this.root, this.channel) as unknown as Row[];
  }

  hasPending(sessionId: string) {
    return !!this.db.prepare("SELECT 1 FROM sends WHERE sessionId=? AND state IN ('queued','running','approval') LIMIT 1").get(sessionId);
  }

  /** 停掉一棵委派树时，撤回它还没开始的活和结果 */
  cancelOrigins(assignmentIds: readonly string[]) {
    if (!assignmentIds.length) return 0;
    const ids = new Set(assignmentIds);
    const rows = this.db.prepare("SELECT sessionId,sendId,origin FROM sends WHERE root=? AND channel=? AND state='queued' AND origin IS NOT NULL").all(this.root, this.channel);
    let count = 0;
    for (const row of rows) {
      if (!ids.has((JSON.parse(String(row.origin)) as Origin).assignmentId)) continue;
      count += this.cancel(String(row.sessionId), String(row.sendId)) ? 1 : 0;
    }
    return count;
  }

  cancel(sessionId: string, sendId: string) {
    return !!this.db.prepare("UPDATE sends SET state='cancelled' WHERE root=? AND channel=? AND sessionId=? AND sendId=? AND state='queued'")
      .run(this.root, this.channel, sessionId, sendId).changes;
  }

  claim(merge: boolean): Claim | undefined {
    return this.write(() => {
      // One writer for a shared workspace, including another desktop/web process using the same data directory.
      if (this.recover()) return;
      const rows = this.db.prepare(`
        SELECT * FROM sends AS s WHERE root=? AND channel=? AND state='queued'
        AND NOT EXISTS (SELECT 1 FROM sends AS old WHERE old.root=s.root AND old.channel=s.channel AND old.sessionId=s.sessionId AND old.state='interrupted' AND old.reviewed=0)
        ORDER BY COALESCE(retrySeq,seq),seq LIMIT ?`).all(this.root, this.channel, MAX_MERGE) as unknown as Row[];
      if (!rows.length) return;
      const group = batch(rows, merge);
      const first = group[0];
      const turnId = randomUUID();
      const update = this.db.prepare("UPDATE sends SET state='running', turnId=?, pid=? WHERE root=? AND channel=? AND sessionId=? AND sendId=?");
      for (const row of group) update.run(turnId, process.pid, this.root, this.channel, row.sessionId, row.sendId);
      const sendIds = group.map((row) => row.sendId);
      this.append(turnId, "claimed", { sendIds, engine: first.engine });
      return {
        sessionId: first.sessionId, engine: first.engine, mode: first.mode, turnId, sendIds, receivedAt: group[group.length - 1].at,
        text: group.map((row) => row.text).join("\n"), due: first.due ? JSON.parse(first.due) as Due : undefined,
        origin: first.origin ? JSON.parse(first.origin) as Origin : undefined,
      };
    });
  }

  /** 插话：把排队的消息挂到正在跑的那一轮上。那一轮已经结束就不挂，消息留在队列里 */
  attach(sessionId: string, sendId: string, turnId: string) {
    return this.write(() => {
      const live = this.db.prepare("SELECT 1 FROM sends WHERE root=? AND channel=? AND sessionId=? AND turnId=? AND state IN ('running','approval') LIMIT 1")
        .get(this.root, this.channel, sessionId, turnId);
      if (!live) return false;
      const moved = this.db.prepare("UPDATE sends SET state='running', turnId=?, pid=? WHERE root=? AND channel=? AND sessionId=? AND sendId=? AND state='queued'")
        .run(turnId, process.pid, this.root, this.channel, sessionId, sendId).changes;
      if (moved) this.append(turnId, "steering", { sendId });
      return !!moved;
    });
  }

  /** 引擎没收下的插话放回队列，原来的位置不变；收下了或不确定都留在这一轮，不会再跑一次 */
  settleSteer(sessionId: string, sendId: string, turnId: string, outcome: "steered" | "refused" | "indeterminate") {
    this.write(() => {
      if (outcome === "refused") {
        this.db.prepare("UPDATE sends SET state='queued', turnId=NULL, pid=NULL WHERE root=? AND channel=? AND sessionId=? AND sendId=? AND turnId=? AND state IN ('running','approval')")
          .run(this.root, this.channel, sessionId, sendId, turnId);
      }
      this.append(turnId, outcome === "steered" ? "steered" : outcome === "refused" ? "steer_refused" : "steer_indeterminate", { sendId });
    });
  }

  /** 同一会话里在它之前还有没认领的消息 */
  queuedBefore(sessionId: string, sendId: string) {
    return !!this.db.prepare(`SELECT 1 FROM sends AS s WHERE root=? AND channel=? AND sessionId=? AND state='queued'
      AND seq < (SELECT seq FROM sends WHERE root=s.root AND channel=s.channel AND sessionId=s.sessionId AND sendId=?) LIMIT 1`)
      .get(this.root, this.channel, sessionId, sendId);
  }

  // Keep the audit trail small. Tool arguments, model deltas and tool outputs belong to the transcript.
  record(turnId: string, type: string, details: object, state?: "approval" | "running") {
    if (!state) return this.append(turnId, type, details);
    this.write(() => {
      const result = this.db.prepare("UPDATE sends SET state=? WHERE turnId=? AND state IN ('running','approval')").run(state, turnId);
      if (result.changes) this.append(turnId, type, details);
    });
  }

  private append(turnId: string, type: string, details: object) {
    this.db.prepare("INSERT INTO turn_events (turnId,at,type,details) VALUES (?,?,?,?)").run(turnId, Date.now(), type, JSON.stringify(details));
  }

  finish(turnId: string, state: Terminal, error?: string) {
    this.write(() => this.complete(turnId, state, error));
  }

  private complete(turnId: string, state: Terminal, error?: string) {
    const result = this.db.prepare("UPDATE sends SET state=?,error=?,pid=NULL WHERE turnId=? AND state IN ('running','approval')")
      .run(state, error ?? null, turnId);
    if (result.changes) this.append(turnId, state, {});
  }

  reviews() {
    const rows = this.db.prepare(`
      SELECT * FROM sends WHERE root=? AND channel=? AND state IN ('interrupted','failed') AND reviewed=0 ORDER BY seq
    `).all(this.root, this.channel) as unknown as Row[];
    const groups = new Map<string, { sessionId: string; turnId: string; text: string; at: number; state: TurnState; error: string | null; canRetry: boolean }>();
    for (const row of rows) {
      const { sessionId, turnId, text, at, state, error } = row;
      if (!turnId) continue;
      const prev = groups.get(turnId);
      if (prev) prev.text += "\n" + text;
      else groups.set(turnId, { sessionId, turnId, text, at, state, error, canRetry: !row.due && !row.origin });
    }
    return [...groups.values()];
  }

  review(sessionId: string, turnId: string) {
    return !!this.db.prepare("UPDATE sends SET reviewed=1 WHERE root=? AND channel=? AND sessionId=? AND turnId=? AND state IN ('interrupted','failed') AND reviewed=0")
      .run(this.root, this.channel, sessionId, turnId).changes;
  }

  /** 核对和入队一起提交。保留原轮记录，用新编号在原位置单独重跑，避免和后续消息合并。 */
  retry(sessionId: string, turnId: string, effectiveMode: (original: Mode) => Mode) {
    return this.write(() => {
      if (!this.review(sessionId, turnId)) throw new Error("这轮消息已处理或不属于当前会话");
      const rows = this.db.prepare("SELECT * FROM sends WHERE root=? AND channel=? AND sessionId=? AND turnId=? ORDER BY seq")
        .all(this.root, this.channel, sessionId, turnId) as unknown as Row[];
      const first = rows[0];
      if (first.due || first.origin) throw new Error("只能重试用户消息");
      const sendId = randomUUID();
      this.db.prepare("INSERT INTO sends (root,channel,sessionId,sendId,text,engine,mode,at,retrySeq) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(this.root, this.channel, sessionId, sendId, rows.map(r => r.text).join("\n"), first.engine,
          effectiveMode(first.mode), Date.now(), first.retrySeq ?? first.seq);
      this.append(turnId, "retry", { sendId });
    });
  }

  events(sessionId: string, turnId: string) {
    return this.db.prepare(`
      SELECT at,type,details FROM turn_events WHERE turnId=? AND EXISTS
      (SELECT 1 FROM sends WHERE root=? AND channel=? AND sessionId=? AND turnId=?) ORDER BY seq
    `).all(turnId, this.root, this.channel, sessionId, turnId).map(({ at, type, details }) => ({ at, type, ...JSON.parse(String(details)) }));
  }

  close() { this.db.close(); }
}
