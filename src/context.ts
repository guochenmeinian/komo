/**
 * 上下文分段：
 *   稳定段  系统提示词，一次启动内逐字节不变，作为缓存前缀
 *   可变段  每轮拼在用户消息前面的 <context> 块：当前时间，记忆变了时附上最新记忆
 *
 *   <context>
 *   now: 2026-12-14 周一 16:04 Asia/Shanghai
 *   memory (updated; replaces any earlier memory list):
 *   - m1 [2026-12-14] 用户叫阿明
 *   </context>
 *   今天周几
 */
import type { Message } from "@earendil-works/pi-ai";

export interface StableInput {
  /** 文件工具的根目录 */
  fsRoot: string;
  /** 有没有 bash 工具 */
  shell?: boolean;
}

export function stableSystem({ fsRoot, shell }: StableInput): string {
  return `You are komo, a personal assistant. Reply in the user's language, briefly.
Each user message starts with a <context> block written by the system, not the user: "now" is the current local time; "memory" lists facts about the user saved in earlier conversations, and a newer list replaces older ones. Use them naturally; don't recite them.
Tools: get_time for another timezone, calculate for any arithmetic (never do math in your head). You cannot browse the web or read anything outside the tools you have; say so instead of guessing.
Memory tools: when the user asks you to remember something, or states a lasting fact about themselves (name, preference, constraint, recurring person or project), call remember with their exact words as quote. When they say a memory is wrong or outdated, call forget, or remember with replaces.
File tools (fs__*) can only touch files under ${fsRoot}; when the user says "sandbox" they mean this folder. Use absolute paths under it. There is no copy tool: to copy, read the file and write it under the new name${shell ? " (or bash cp)" : ""}; fs__move_file renames and removes the original.
Only say you did something if a tool result confirms it.${shell ? `
bash runs commands with that folder as the working directory, inside an OS sandbox: no network, no writes outside it. Prefer file tools for reading and writing files; use bash for scripts (python3), counting, searching, sorting, archiving.` : ""}
Some actions need the user's approval. If a tool result says the user denied it, do not retry; say what you wanted to do and ask.
A user message starting with "[earlier conversation, summarized]" replaces older messages; trust it as history.
A user message starting with "[scheduled task …]" was not typed by the user: it is a task you scheduled earlier with schedule_task and it is due now. Do it and speak to the user directly (e.g. give the reminder); don't schedule it again.`;
}

export const nowLine = (now: Date, timeZone = "Asia/Shanghai") => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("zh-CN", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return `now: ${p.year}-${p.month}-${p.day} ${p.weekday} ${p.hour}:${p.minute} ${timeZone}`;
};

export interface TurnContextInput {
  now: Date;
  timeZone?: string;
  /** 记忆块；只在记忆变了（或者这个会话还没看过）时给 */
  memory?: string;
}

export function turnContext({ now, timeZone, memory }: TurnContextInput): string {
  const lines = [nowLine(now, timeZone)];
  if (memory !== undefined) lines.push("memory (updated; replaces any earlier memory list):", memory);
  return `<context>\n${lines.join("\n")}\n</context>`;
}

const CONTEXT_RE = /^<context>\n[\s\S]*?\n<\/context>\n/;

/** 去掉 <context> 块，剩下用户原话 */
export const stripContext = (content: string) => content.replace(CONTEXT_RE, "");

/** 消息里用户说过的话（不含 <context> 和折叠摘要） */
export const userTextsOf = (messages: Message[]) => messages
  .filter((m) => m.role === "user")
  .map((m) => stripContext(typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")))
  .filter((t) => !t.startsWith("[earlier conversation, summarized]") && !t.startsWith("[scheduled task "));

/**
 * 记什么时候该把记忆放进上下文：这个会话第一次、记忆变了、刚折叠过（摘要里可能没有记忆）。
 * 状态只在内存里，重启后的第一轮会再放一次。
 */
export class MemoryInjector {
  private shown: string | null = null;
  constructor(private memory: { version(): string; block(): string }) {}
  /** 这一轮要放的记忆块，不用放返回 undefined */
  next(): string | undefined {
    const v = this.memory.version();
    if (v === this.shown) return undefined;
    this.shown = v;
    return this.memory.block();
  }
  reset() { this.shown = null; }
}
