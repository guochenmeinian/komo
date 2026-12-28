/**
 * 上下文分段：
 *   稳定段  系统提示词（systemParts 的各节），一次启动内逐字节不变，作为缓存前缀
 *   可变段  每轮拼在用户消息前面的 <context> 块：当前时间，记忆变了时附上最新记忆
 *
 *   <context>
 *   now: 2026-12-14 周一 16:04:12 UTC+8
 *   memory (updated; replaces any earlier memory list):
 *   - m1 [2026-12-14] 用户叫阿明
 *   </context>
 *   今天周几
 */
import type { Message } from "@earendil-works/pi-ai";
import { LOCAL_TZ } from "../shared/time.js";

export const nowLine = (now: Date, timeZone = LOCAL_TZ) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("zh-CN", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  const offset = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" }).formatToParts(now).find((x) => x.type === "timeZoneName")?.value.replace("GMT", "UTC") || "UTC";
  return `now: ${p.year}-${p.month}-${p.day} ${p.weekday} ${p.hour}:${p.minute}:${p.second} ${offset}`;
};

export interface TurnContextInput {
  now: Date;
  timeZone?: string;
  /** 记忆块；只在记忆变了（或者这个会话还没看过）时给 */
  memory?: string;
  /** 技能目录，同样只在变了时给 */
  skills?: string;
  /** 对话旁边开着的歌，每轮都给 */
  open?: string;
  /** 按这条消息的词从主题笔记、归档、别的会话里召回的段落 */
  recalled?: string;
}

export function turnContext({ now, timeZone, memory, skills, open, recalled }: TurnContextInput): string {
  const lines = [nowLine(now, timeZone)];
  if (memory !== undefined) lines.push("memory (updated; replaces any earlier memory list):", memory);
  if (skills !== undefined) lines.push("skills (updated; replaces any earlier skills list):", skills);
  if (open) lines.push(open);
  if (recalled) lines.push(recalled);
  return `<context>\n${lines.join("\n")}\n</context>`;
}

const CONTEXT_RE = /^<context>\n[\s\S]*?\n<\/context>\n/;

/** 去掉 <context> 块，剩下用户原话 */
export const stripContext = (content: string) => content.replace(CONTEXT_RE, "");

/** 消息里用户说过的话（不含 <context> 和折叠摘要） */
export const userTextsOf = (messages: Message[]) => messages
  .filter((m) => m.role === "user")
  .map((m) => stripContext(typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")))
  .filter((t) => !/^\[(earlier conversation, summarized|automation |check back |wait |scheduled task )/.test(t));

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
