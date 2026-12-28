/**
 * 一段对话交给模型时的样子：折叠过的话，第一条是摘要，后面是保留的原文。
 * harness 只认这个形状，不关心会话存在哪；runtime/session.ts 的 Session 实现它。
 */
import type { Message } from "@earendil-works/pi-ai";

export interface MessageEntry { type: "message"; turnId?: string; id: string; ts: number; message: Message }
export interface CompactionEntry {
  type: "compaction"; id: string; ts: number;
  summary: string;
  /** 从这条消息开始保留原文，之前的都由 summary 代替 */
  firstKeptId: string;
  tokensBefore: number;
  tokensAfter: number;
}

export interface SessionView {
  /** 交给模型的消息：有摘要时第一条是摘要 */
  messages: Message[];
  /** 保留原文的那些消息条目，和 messages 里摘要之后的部分一一对应 */
  kept: MessageEntry[];
  compaction?: CompactionEntry;
  /** 最近一次折叠之后有没有新的模型回复；有的话它的 usage 就是真实的上下文大小 */
  answeredSinceCompaction: boolean;
}

export const SUMMARY_HEADER = "[earlier conversation, summarized]";
export const summaryMessage = (summary: string, ts = Date.now()): Message =>
  ({ role: "user", content: `${SUMMARY_HEADER}\n${summary}`, timestamp: ts });

/** 能被折叠的对话 */
export interface CompactableHistory {
  view(): SessionView;
  appendCompaction(c: Omit<CompactionEntry, "type" | "id" | "ts">): CompactionEntry;
}
