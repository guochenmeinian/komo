import { existsSync } from "node:fs";
import { join } from "node:path";
import type { App } from "../runtime/app.js";
import type { AppEvent } from "../runtime/events.js";
import type { Answer, Mode } from "../tools/permission.js";
import { snapshot } from "./presentation.js";
import type { Session } from "../runtime/session.js";

export type ConversationEvent = AppEvent & { sessionId: string };
type ConversationStatus = "idle" | "queued" | "running" | "approval" | "completed" | "failed" | "interrupted";

export class Conversations {
  private selected: Session;
  private readonly listeners = new Set<(event: ConversationEvent) => void>();
  private readonly live: AppEvent[] = [];
  private readonly finished = new Map<string, "completed" | "failed">();
  private readonly unsubscribe: () => void;

  constructor(private readonly app: App) {
    this.selected = app.session;
    this.unsubscribe = app.on((event) => {
      if (event.type === "turn_end" && app.session !== this.selected) {
        this.finished.set(app.session.id, event.error ? "failed" : "completed");
      }
      if (event.type === "turn_end" || (event.type === "state" && !app.busy)) this.live.length = 0;
      const previous = this.live.at(-1);
      if (event.type === "text" && previous?.type === "text") {
        this.live[this.live.length - 1] = { type: "text", delta: (event.replace ? "" : previous.delta) + event.delta };
      } else if (event.type !== "state" && event.type !== "skill" && event.type !== "brief" && event.type !== "turn_end") {
        this.live.push(event);
      }
      this.emit(event, event.sessionId ?? app.session.id);
      if (event.type === "turn_start" || event.type === "approval" || event.type === "approval_done") {
        this.emit({ type: "state" }, app.session.id);
      }
    });
  }

  private emit(event: AppEvent, sessionId = this.selected.id) {
    for (const listener of this.listeners) listener({ ...event, sessionId });
  }

  private blank?: Session;
  get selectedId() { return this.selected.id; }

  on(listener: (event: ConversationEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  fork() {
    const view = new Conversations(this.app);
    view.selected = this.selected;
    view.live.push(...this.live);
    return view;
  }

  dispose() { this.unsubscribe(); }

  run() { return this.app.run({ merge: true }); }

  /** reuse：已经有一段还没说过话的对话就回到那段，不再新开 */
  newSession(reuse = false) {
    const empty = (s?: Session) => !!s && !s.messageCount && !this.app.turns?.hasPending(s.id);
    const found = reuse ? [this.selected, this.blank].find(empty) : undefined;
    const session = this.blank = found ?? this.app.createSession();
    this.app.permissionsFor(session).mode = this.app.permissionsFor(this.selected).mode;
    this.openSession(session.id);
    return session.id;
  }

  openSession(id: string) {
    this.selected = this.app.getSession(id);
    this.finished.delete(id);
    this.emit({ type: "state" });
  }

  send(text: string, id = this.selected.id, sendId?: string) {
    const receipt = this.app.submit(text, this.app.getSession(id), sendId);
    if (!receipt.duplicate) this.app.refresh();
    return receipt;
  }

  cancelSend(sendId: string, id = this.selected.id) {
    if (!this.app.turns?.cancel(id, sendId)) throw new Error("消息已开始处理或已撤回");
    this.app.refresh();
  }

  review(turnId: string, id = this.selected.id) {
    if (!this.app.turns?.review(id, turnId)) throw new Error("这轮任务已处理或不属于当前会话");
    this.app.refresh();
    this.app.inbox.poke();
  }

  approve(id: string, answer: Answer, sessionId = this.selected.id) {
    return sessionId === this.app.session.id && this.app.answer(id, answer);
  }

  setMode(mode: Mode, id = this.selected.id) {
    this.app.setMode(mode, this.app.getSession(id));
  }

  setEngine(value: unknown, id = this.selected.id) {
    const session = this.app.getSession(id);
    // 开过口的会话不换引擎：另一家接不上原来的线程和工具记录。想换就新开一个
    if (session.messageCount && value !== this.app.engineFor(session)) throw new Error("对话开始后不能换 AI，请新开一个对话");
    this.app.setEngine(value, session);
  }

  stop(id = this.selected.id, turnId?: string) {
    return this.app.stop(id, turnId);
  }

  retry(turnId: string, id = this.selected.id) {
    if (!this.app.turns || this.app.inbox.isClosed) throw new Error("收件箱已关闭");
    const permissions = this.app.permissionsFor(this.app.getSession(id));
    this.app.turns.retry(id, turnId, mode => permissions.effectiveMode(mode));
    this.app.getSession(id).retried(turnId);
    this.app.refresh();
    this.app.inbox.poke();
  }

  trashSession(id: string) {
    if ((this.app.busy && this.app.session.id === id) || this.app.inbox.pending.some((e) => e.session?.id === id)) {
      throw new Error("等这段对话处理完再删除");
    }
    this.app.archive(id);
    this.finished.delete(id);
    if (this.selected.id === id) {
      const latest = this.app.store.latest({ withMessages: true });
      if (latest) this.openSession(latest.id);
      else this.newSession();
    } else this.emit({ type: "state" });
  }

  restoreSession(id: string) {
    this.app.store.restore(id);
    this.openSession(id);
  }

  snapshot(o: { traceBase?: string; traceUp?: boolean; skipHistory?: boolean } = {}) {
    const app = this.app;
    const pending = app.turns?.pending() ?? [];
    const reviews = app.turns?.reviews() ?? [];
    const running = app.busy ? app.session.id : null;
    const stored = app.sessionList();
    const listed = new Map(stored.map((s) => [s.id, { ...s, status: (this.finished.get(s.id) ?? "idle") as ConversationStatus }]));
    for (const row of pending) {
      const id = row.sessionId;
      if (!listed.has(id)) listed.set(id, { id, title: row.text.split("\n")[0].slice(0, 40), mtime: row.at, messages: 0, status: "queued" });
      else listed.get(id)!.status = "queued";
    }
    for (const row of reviews) {
      const id = row.sessionId;
      if (!existsSync(join(app.store.dir, `${id}.jsonl`))) continue;
      const status = row.state === "interrupted" ? "interrupted" : "failed";
      if (!listed.has(id)) listed.set(id, { id, title: row.text.split("\n")[0].slice(0, 40), mtime: row.at, messages: 0, status });
      else if (status === "interrupted" || listed.get(id)!.status !== "queued") listed.get(id)!.status = status;
    }
    if (running) {
      const start = this.live.find((e) => e.type === "turn_start");
      const title = start?.due?.task.prompt ?? start?.user ?? "";
      if (!listed.has(running)) {
        listed.set(running, { id: running, title: title.split("\n")[0].slice(0, 40), mtime: Date.now(), messages: 0, status: "running" });
      }
      listed.get(running)!.status = app.pendingApprovals.length ? "approval" : "running";
    }
    const busy = running === this.selected.id;
    const queue = pending.filter((e) => e.sessionId === this.selected.id).map(({ text, sendId, at }) => ({ text, sendId, at }));
    return {
      ...snapshot(app, o, this.selected),
      sessions: [...listed.values()].sort((a, b) => b.mtime - a.mtime),
      mode: app.permissionsFor(this.selected).mode,
      busy,
      activeTurnId: busy ? app.activeTurnId : undefined,
      waitingOn: !busy && running && app.pendingApprovals.length ? running : null,
      workerBusy: app.busy || pending.length > 0 || app.inbox.size > 0,
      queue,
      queued: queue.map((e) => e.text),
      reviews: reviews.filter((r) => r.sessionId === this.selected.id).map((r) => ({
        ...r, events: app.turns!.events(r.sessionId, r.turnId),
      })),
      approvals: busy ? app.pendingApprovals : [],
      live: busy && !o.skipHistory ? this.live.slice() : [],
    };
  }
}
