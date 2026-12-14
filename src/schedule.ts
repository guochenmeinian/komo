/**
 * 定时任务：模型用 schedule_task 安排"到点做什么"，到点后 runtime 自己开一轮，不用等用户说话。
 * 提醒（"10 分钟后提醒我喝水"）、每天的例行（"每天 9 点帮我看看 todo"）、回访（"过一小时我回来看看结果"）都是它。
 *
 *   data/tasks.json
 *   [{"id":"t3","prompt":"提醒用户喝水","next":"2026-12-14T09:10:00.000Z","everyMinutes":0,"created":"…","runs":0}]
 *
 *   时间    模型给本地时间 "2026-12-14 17:10"（时区默认 Asia/Shanghai），存成 UTC
 *   重复    everyMinutes：0 只跑一次，60 每小时，1440 每天，10080 每周
 *   错过    komo 没开着时到期的：一次性的开机后补跑一次，重复的只补一次、然后排到下一个未来的时间
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tools.js";

export interface Task {
  id: string;
  prompt: string;
  /** 下次到期，UTC ISO */
  next: string;
  everyMinutes: number;
  created: string;
  runs: number;
}

/** 到期的一次：late 是晚了多少分钟（komo 没开着时错过的） */
export interface Due { task: Task; late: number }

/** 某时区里某个时刻相对 UTC 的偏移，毫秒 */
function tzOffset(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - at.getTime();
}

/** "2026-12-14 17:10" 或 "2026-12-14T17:10" 按 timeZone 的本地时间解析 */
export function parseLocal(s: string, timeZone = "Asia/Shanghai"): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) throw new Error(`time must look like 2026-12-14 17:10, got "${s}"`);
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const first = guess - tzOffset(new Date(guess), timeZone);
  return new Date(guess - tzOffset(new Date(first), timeZone)); // 再算一次，跨夏令时也对
}

/** 显示用的本地时间：12-14 17:10 */
export const fmtLocal = (d: Date, timeZone = "Asia/Shanghai") => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

export const repeatLabel = (m: number) =>
  !m ? "一次" : m === 1440 ? "每天" : m === 10080 ? "每周" : m % 60 === 0 ? `每 ${m / 60} 小时` : `每 ${m} 分钟`;

export class Scheduler {
  private tasks: Task[] = [];

  constructor(readonly file: string) {
    this.tasks = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Task[]) : [];
  }

  private save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, `${JSON.stringify(this.tasks, null, 2)}\n`);
  }

  list(): readonly Task[] { return [...this.tasks].sort((a, b) => a.next.localeCompare(b.next)); }

  add(input: { prompt: string; at: Date; everyMinutes?: number }, now = new Date()): Task {
    const every = Math.max(0, Math.round(input.everyMinutes ?? 0));
    if (every && every < 5) throw new Error("repeating tasks must be at least 5 minutes apart");
    let next = input.at.getTime();
    if (next <= now.getTime()) {
      if (!every) throw new Error(`that time has already passed (${input.at.toISOString()})`);
      while (next <= now.getTime()) next += every * 60_000;
    }
    const n = Math.max(0, ...this.tasks.map((t) => Number(t.id.slice(1)))) + 1;
    const task: Task = { id: `t${n}`, prompt: input.prompt.trim(), next: new Date(next).toISOString(), everyMinutes: every, created: now.toISOString(), runs: 0 };
    this.tasks.push(task);
    this.save();
    return task;
  }

  cancel(id: string): Task {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`no task with id ${id}`);
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this.save();
    return t;
  }

  /** 取出到期的：一次性的删掉，重复的排到下一个未来的时间；错过多次的重复任务只算一次 */
  takeDue(now = new Date()): Due[] {
    const due: Due[] = [];
    for (const t of this.list()) {
      const at = new Date(t.next).getTime();
      if (at > now.getTime()) continue;
      due.push({ task: { ...t }, late: Math.floor((now.getTime() - at) / 60_000) });
      if (!t.everyMinutes) this.tasks = this.tasks.filter((x) => x.id !== t.id);
      else {
        let next = at;
        while (next <= now.getTime()) next += t.everyMinutes * 60_000;
        Object.assign(this.tasks.find((x) => x.id === t.id)!, { next: new Date(next).toISOString(), runs: t.runs + 1 });
      }
    }
    if (due.length) this.save();
    return due;
  }

  /** 下一个到期的时间，没有返回 null */
  nextAt(): Date | null {
    const t = this.list()[0];
    return t ? new Date(t.next) : null;
  }
}

export function scheduleTools(s: Scheduler, timeZone = "Asia/Shanghai", onChange?: () => void): ToolDef[] {
  const add = defineTool({
    name: "schedule_task",
    description: `Schedule something for yourself to do later, without the user asking again: a reminder, a daily routine, or checking back on something. At that time you will get a message starting with [scheduled task …] and should do the task then. Times are local (${timeZone}); compute them from the "now" line.`,
    parameters: Type.Object({
      prompt: Type.String({ description: "What to do at that time, written as an instruction to yourself, e.g. 提醒用户喝水" }),
      at: Type.String({ description: "First run, local time, format 2026-12-14 17:10" }),
      every_minutes: Type.Optional(Type.Number({ description: "Repeat interval in minutes: 1440 daily, 10080 weekly; omit or 0 for once" })),
    }),
    run: ({ prompt, at, every_minutes }) => {
      const t = s.add({ prompt, at: parseLocal(at, timeZone), everyMinutes: every_minutes });
      onChange?.();
      return `scheduled ${t.id}: ${fmtLocal(new Date(t.next), timeZone)} (${repeatLabel(t.everyMinutes)}) — ${t.prompt}`;
    },
  });
  const list = defineTool({
    name: "list_tasks",
    description: "List scheduled tasks with their ids and next run times.",
    parameters: Type.Object({}),
    run: () => s.list().map((t) => `${t.id} · ${fmtLocal(new Date(t.next), timeZone)} · ${repeatLabel(t.everyMinutes)} · ${t.prompt}`).join("\n") || "(no tasks)",
  });
  const cancel = defineTool({
    name: "cancel_task",
    description: "Cancel a scheduled task by id.",
    parameters: Type.Object({ id: Type.String() }),
    run: ({ id }) => { const t = s.cancel(id); onChange?.(); return `cancelled ${t.id}: ${t.prompt}`; },
  });
  return [
    { ...add, risk: "write" as const }, { ...list, risk: "read" as const }, { ...cancel, risk: "write" as const },
  ].map((t) => ({ ...t, source: "schedule" }));
}

/** 定时任务那一轮的"用户消息"：明确标出不是用户说的 */
export const taskMessage = (d: Due, timeZone = "Asia/Shanghai") =>
  `[scheduled task ${d.task.id}, ${repeatLabel(d.task.everyMinutes)}, set ${fmtLocal(new Date(d.task.created), timeZone)}${d.late >= 2 ? `, ${d.late} min late because komo was not running` : ""}] ${d.task.prompt}`;
