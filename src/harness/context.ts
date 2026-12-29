/**
 * 上下文分段：
 *   稳定段  系统提示词（systemParts 的各节），一次启动内逐字节不变，作为缓存前缀
 *   可变段  每轮拼在用户消息前面的 <context> 块：当前时间、变了的技能目录、和这条消息相关的记忆
 *
 *   <context>
 *   Hindsight: prior user context, possibly outdated. ...
 *   用户叫阿明
 *   now: 2026-12-14 周一 16:04:12 UTC+8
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
  /** 技能目录；只在变了（或者这个会话还没看过）时给 */
  skills?: string;
  /** 对话旁边开着的歌，每轮都给 */
  open?: string;
  /** 用户填的个人资料，和 Hindsight 按这条消息召回的记忆 */
  recalled?: string;
}

export function turnContext({ now, timeZone, skills, open, recalled }: TurnContextInput): string {
  const lines: string[] = [];
  if (skills !== undefined) lines.push("skills (updated; replaces any earlier skills list):", skills);
  if (open) lines.push(open);
  if (recalled) lines.push(recalled);
  lines.push(nowLine(now, timeZone));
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
 * 决定这一轮要不要放技能目录：这个会话第一次、目录变了、刚折叠过（摘要里可能没有目录）。
 * 状态只在内存里，重启后的第一轮会再放一次。
 */
export class BlockInjector {
  private shown: string | null = null;
  constructor(private source: { version(): string; block(): string }) {}
  /** 这一轮要放的内容，不用放返回 undefined */
  next(): string | undefined {
    const v = this.source.version();
    if (v === this.shown) return undefined;
    this.shown = v;
    return this.source.block();
  }
  reset() { this.shown = null; }
}

const CLIP_LINE = /^- .*[\\/]selection-[a-f0-9-]{36}\.png$/;
/**
 * 选区和谱面图片直接随消息发给模型。会话记录里留着它们的文件路径，但不能给模型看：
 * 它会以为还要自己打开，先用 read 再用 bash 反复试，每次都停下来等人批准。其他附件的路径照常保留。
 */
export function hideClipPaths(text: string): string {
  const [body, ...rest] = text.split("\n\n[attached files]\n");
  if (!rest.length) return text;
  return body + rest.map((block) => {
    const lines = block.split("\n").filter((line) => !CLIP_LINE.test(line));
    return lines.some((line) => line.trim()) ? "\n\n[attached files]\n" + lines.join("\n") : "";
  }).join("");
}
