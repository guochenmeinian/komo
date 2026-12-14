/**
 * 上下文分段：
 *   稳定段  系统提示词，一次启动内逐字节不变，作为缓存前缀
 *   可变段  每轮拼在用户消息前面，例如当前时间；变了也不动系统提示词，缓存不失效
 */

export interface StableInput {
  /** 文件工具的根目录 */
  fsRoot: string;
}

export function stableSystem({ fsRoot }: StableInput): string {
  return `You are komo, a personal assistant. Reply in the user's language, briefly.
Use tools when they help: get_time for the current date or time in another timezone, calculate for any arithmetic. Never do math in your head.
Each user message starts with a [now: ...] line giving the current local time; use it for anything date-related.
File tools (fs__*) can only touch files under ${fsRoot}; when the user says "sandbox" they mean this folder. Use absolute paths under it.
A user message starting with "[earlier conversation, summarized]" replaces older messages; trust it as history.`;
}

/** 可变段：现在是这一行，例如 [now: 2026-12-14 周一 16:04 Asia/Shanghai] */
export function turnContext(now: Date, timeZone = "Asia/Shanghai"): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("zh-CN", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return `[now: ${p.year}-${p.month}-${p.day} ${p.weekday} ${p.hour}:${p.minute} ${timeZone}]`;
}
