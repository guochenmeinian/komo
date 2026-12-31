/** 每轮只附当前状态。标签由程序生成，外部文本只能作为数据。 */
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
  /** 用户的笔记库在哪，每轮都给 */
  notes?: string;
  /** 对话旁边开着的歌，每轮都给 */
  open?: string | Record<string, unknown>;
  chart?: Record<string,unknown>;
  pdf?: Record<string,unknown>;
  backingTask?: Record<string,unknown>;
  profile?: Record<string, string>;
  recalled?: string;
}

const escapeXml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

export function turnContext({ now, timeZone, skills, notes, open, chart, pdf, backingTask, profile, recalled }: TurnContextInput): string {
  const lines = ["<context>"];
  function block(tag: string, data: unknown) {
    if (data === undefined) return;
    const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
    lines.push("  <" + tag + ">", ...escapeXml(text).split("\n").map(line => "    " + line), "  </" + tag + ">");
  }
  block("skills", skills);
  if (notes || open || chart || pdf || backingTask) block("workspace", { notes_folder:notes, open_song:open, chart, pdf, backing_task:backingTask });
  if (profile && Object.values(profile).some(Boolean)) block("user_profile", profile);
  if (recalled) block("memories", recalled.length > 6000 ? recalled.slice(0,5999) + "…" : recalled);
  lines.push("  <time>" + escapeXml(nowLine(now,timeZone).slice(5)) + "</time>", "</context>");
  return lines.join("\n");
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
