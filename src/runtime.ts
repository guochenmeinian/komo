/**
 * runtime 的收件箱：用户消息和到期的定时任务都先进这里，主循环一次取一轮来跑，同一时间只跑一轮。
 *
 *   忙时排队    跑一轮的时候来的消息先排着，这一轮结束再取
 *   合并        取的时候，排在最前面的连续几条用户消息合成一轮（最多 30 条），对应"人连着发了好几句"；
 *               定时任务不合并，一个任务一轮；管道输入不合并，一行一轮，方便写脚本
 *   确认        权限确认要的回答也从这里拿：队首是用户消息就用它，否则等下一条
 *   结束        输入关了且队列空了才结束；keepAlive 返回 true 时继续等（例如几分钟内有定时任务要到期）
 */
import type { Claim } from "./turn-store.js";
import type { Due } from "./schedule.js";
import type { Session } from "./session.js";

export type InEvent =
  | { kind: "user"; text: string; at: number; session?: Session }
  | { kind: "task"; due: Due; at: number; session?: Session }
  | { kind: "compact"; session: Session; finish: () => void };

export type Turn =
  | { kind: "claim"; claim: Claim }
  | { kind: "user"; text: string; merged: number; session?: Session }
  | { kind: "task"; due: Due; session?: Session }
  | Extract<InEvent, { kind: "compact" }>;

export const MAX_MERGE = 30;

export class Inbox {
  private q: InEvent[] = [];
  private wake: (() => void) | null = null;
  private answer: ((s: string | null) => void) | null = null;
  private closed = false;

  get size() { return this.q.length; }
  get pending(): readonly InEvent[] { return this.q; }
  get isClosed() { return this.closed; }

  push(e: InEvent) {
    if (e.kind === "user" && this.answer) { const a = this.answer; this.answer = null; a(e.text); return; }
    this.q.push(e);
    this.poke();
  }

  close() {
    this.closed = true;
    if (this.answer) { const a = this.answer; this.answer = null; a(null); }
    this.poke();
  }

  /** 让等着的 nextTurn 重新看一眼（定时器每次检查完调用） */
  poke() { const w = this.wake; this.wake = null; w?.(); }

  async nextTurn(merge: boolean, keepAlive: () => boolean = () => false, take?: () => Claim | undefined): Promise<Turn | null> {
    for (;;) {
      const first = this.q[0];
      if (first) {
        this.q.shift();
        if (first.kind === "compact") return first;
        if (first.kind === "task") return { kind: "task", due: first.due, ...(first.session && { session: first.session }) };
        const texts = [first.text];
        for (const next of this.q) {
          if (!merge || texts.length === MAX_MERGE || next.kind !== "user" || next.session !== first.session) break;
          texts.push(next.text);
        }
        this.q.splice(0, texts.length - 1);
        return { kind: "user", text: texts.join("\n"), merged: texts.length, ...(first.session && { session: first.session }) };
      }
      if (this.closed && !keepAlive()) return null;
      const claim = take?.();
      if (claim) return { kind: "claim", claim };
      await new Promise<void>((r) => { this.wake = r; });
    }
  }

  /** 权限确认的回答：队首是用户消息就拿走，否则等下一条用户消息；输入关了返回 null */
  takeAnswer(): Promise<string | null> {
    const i = this.q.findIndex((e) => e.kind === "user");
    if (i === 0) return Promise.resolve((this.q.shift() as { text: string }).text);
    if (this.closed) return Promise.resolve(null);
    return new Promise((r) => { this.answer = r; });
  }
}
