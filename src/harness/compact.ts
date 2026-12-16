/**
 * 折叠：上下文太长时，把较早的消息交给模型写成一段结构化摘要，只保留最近的原文。
 *
 *   什么时候    contextTokens(view) > triggerTokens（默认模型窗口的 80%，最多 400k），每轮开始前检查；/compact 手动
 *   切在哪      从最新往回数，攒够 keepTokens 后停在那里或更早的第一条用户消息上；切点只能是用户消息，
 *               所以工具调用和它的结果不会被拆开，最后一轮总是整轮保留
 *   摘要        一次模型调用，固定六节；上一次的摘要也在输入里，会被合并
 *   存          写一条 compaction 条目，原始消息不删
 *   保护        折完没变小就不存，并且这次启动内不再自动折
 *
 * 每次折叠在 Langfuse 里是一条 compact trace，下面一个 generation。
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { streamBrain, type Brain } from "./model.js";
import { DEFAULT_WINDOW } from "./model-window.js";
import { summaryMessage, type Session, type SessionView } from "../runtime/session.js";
import { inSpan, json, traceIdOf } from "../shared/trace.js";

export interface CompactionSettings {
  triggerTokens: number;
  keepTokens: number;
}

/** 窗口再大也到这里就折：每次调用都要重发全部历史，1M 窗口等到 800k 才折又慢又贵 */
const MAX_TRIGGER = 400_000;

export function compactionSettings(brain?: Brain, env: NodeJS.ProcessEnv = process.env): CompactionSettings {
  const window = brain?.model.contextWindow || DEFAULT_WINDOW;
  return {
    triggerTokens: Number(env.KOMO_COMPACT_TOKENS) || Math.min(Math.floor(window * 0.8), MAX_TRIGGER),
    keepTokens: Number(env.KOMO_KEEP_TOKENS) || 20_000,
  };
}

/** 粗估：中日韩字符一个算 1 token，其他 4 个字符算 1 token */
export function estimateTokens(text: string): number {
  let cjk = 0, other = 0;
  for (const ch of text) (ch.codePointAt(0)! >= 0x2e80 ? cjk++ : other++);
  return cjk + Math.ceil(other / 4);
}

/** 一条消息转成摘要用的文本；工具结果最多 2000 字 */
export function messageText(m: Message, maxTool = 2000): string {
  if (m.role === "user") return typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n");
  if (m.role === "assistant") {
    return m.content.map((c) => (c.type === "text" ? c.text : c.type === "toolCall" ? `→ ${c.name}(${JSON.stringify(c.arguments)})` : "")).filter(Boolean).join("\n");
  }
  const t = m.content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n");
  return t.length > maxTool ? `${t.slice(0, maxTool)}…` : t;
}

export const estimateMessages = (ms: Message[]) => ms.reduce((n, m) => n + estimateTokens(messageText(m, Infinity)) + 4, 0);

/**
 * 当前上下文多大：折叠之后有过模型回复，就用最后一次回复的真实用量（输入 + 缓存 + 输出）；
 * 否则（刚折叠完、或者还没聊）只能估。
 */
export function contextTokens(view: SessionView): number {
  if (view.answeredSinceCompaction) {
    for (let i = view.messages.length - 1; i >= 0; i--) {
      const m = view.messages[i];
      if (m.role === "assistant" && m.usage && m.usage.input + m.usage.cacheRead > 0) {
        return m.usage.input + m.usage.cacheRead + m.usage.cacheWrite + m.usage.output + estimateMessages(view.messages.slice(i + 1));
      }
    }
  }
  return estimateMessages(view.messages);
}

/**
 * 在 kept 里找切点：返回第一条保留原文的下标；没东西可折返回 -1。
 * 从最新往回累加，攒够 keepTokens 后停在那里或更早的第一条用户消息上，所以最后一轮总是整轮保留；
 * 全部加起来都不到 keepTokens，说明不用折。
 */
export function findCut(kept: Message[], keepTokens: number): number {
  let acc = 0;
  for (let i = kept.length - 1; i >= 0; i--) {
    acc += estimateTokens(messageText(kept[i], Infinity)) + 4;
    if (kept[i].role === "user" && acc >= keepTokens) return i > 0 ? i : -1;
  }
  return -1;
}

const SUMMARY_SYSTEM = `You compress the older part of a conversation between a user and an AI assistant. Your summary replaces those messages, so keep everything needed to continue.
Write in the conversation's language. Use exactly these sections, each a few short bullets (write "none" if empty):
## Goal
## Constraints & preferences
## Progress
(Done / In progress / Blocked)
## Key decisions
## Next steps
## Critical context
(exact file paths, names, numbers, values the assistant must not lose)
If the input starts with an earlier summary, merge it in. Stay under 400 words. Output only the summary.`;

export function serialize(ms: Message[]): string {
  return ms.map((m) => {
    const who = m.role === "toolResult" ? `tool ${m.toolName}` : m.role;
    return `[${who}]\n${messageText(m)}`;
  }).join("\n\n");
}

export type CompactResult =
  | { status: "done"; tokensBefore: number; tokensAfter: number; summarized: number; kept: number; traceId: string }
  | { status: "skipped"; reason: string; tokensBefore: number; tokensAfter?: number; traceId?: string };

export interface CompactInput {
  brain: Brain;
  session: Session;
  settings: CompactionSettings;
  sessionId?: string;
  /** true：不管有没有超过阈值都折（/compact） */
  force?: boolean;
  signal?: AbortSignal;
}

export async function compact(input: CompactInput): Promise<CompactResult> {
  const { session, settings } = input;
  const view = session.view();
  const tokensBefore = contextTokens(view);
  if (!input.force && tokensBefore <= settings.triggerTokens) return { status: "skipped", reason: "under threshold", tokensBefore };
  const keptMsgs = view.kept.map((e) => e.message);
  const cut = findCut(keptMsgs, settings.keepTokens);
  if (cut < 0) return { status: "skipped", reason: "nothing old enough to summarize", tokensBefore };

  // 要摘要的部分：上一次的摘要（如果有）+ 切点之前的原文
  const older = [...(view.compaction ? [view.messages[0]] : []), ...keptMsgs.slice(0, cut)];
  return inSpan("compact", {
    "langfuse.trace.name": "compact", "langfuse.session.id": input.sessionId, "session.id": input.sessionId,
    "langfuse.observation.type": "span", "langfuse.trace.input": `${older.length} messages → summary`,
    "komo.tokens_before": tokensBefore,
  }, async (span) => {
    const traceId = traceIdOf(span);
    const summary = await summarize(input.brain, older, input.signal);
    const after = [summaryMessage(summary), ...keptMsgs.slice(cut)];
    // 保护用估算对估算比；报出去的 tokensAfter 用"真实的 before - 估算差值"，和 tokensBefore 同一口径（含系统提示词和工具定义）
    const estBefore = estimateMessages(view.messages), estAfter = estimateMessages(after);
    const tokensAfter = Math.max(0, tokensBefore - estBefore + estAfter);
    span.setAttributes({ "komo.tokens_after": tokensAfter, "komo.messages_summarized": older.length, "komo.messages_kept": keptMsgs.length - cut });
    if (estAfter >= estBefore) {
      span.setAttributes({ "langfuse.trace.output": "skipped: summary not smaller", "langfuse.observation.level": "WARNING" });
      return { status: "skipped", reason: "summary not smaller", tokensBefore, tokensAfter, traceId };
    }
    session.appendCompaction({ summary, firstKeptId: view.kept[cut].id, tokensBefore, tokensAfter });
    span.setAttribute("langfuse.trace.output", summary);
    span.setAttribute("langfuse.observation.output", summary);
    return { status: "done", tokensBefore, tokensAfter, summarized: older.length, kept: keptMsgs.length - cut, traceId };
  });
}

async function summarize(brain: Brain, older: Message[], signal?: AbortSignal): Promise<string> {
  const user: Message = { role: "user", content: `Summarize this conversation:\n\n${serialize(older)}`, timestamp: Date.now() };
  return inSpan("generation", {
    "langfuse.observation.type": "generation", "langfuse.observation.model.name": brain.model.id, "gen_ai.request.model": brain.model.id,
    "langfuse.observation.input": json([{ role: "system", content: SUMMARY_SYSTEM }, user], 60_000),
  }, async (span) => {
    const s = streamBrain(brain, { systemPrompt: SUMMARY_SYSTEM, messages: [user] }, { signal });
    for await (const _ of s) { /* 摘要不需要流式显示 */ }
    const m: AssistantMessage = await s.result();
    if (m.stopReason === "error" || m.stopReason === "aborted") throw new Error(`summary failed: ${m.errorMessage ?? m.stopReason}`);
    const text = m.content.filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    span.setAttributes({
      "langfuse.observation.output": text,
      "langfuse.observation.usage_details": JSON.stringify({ input: m.usage.input, input_cached_tokens: m.usage.cacheRead, output: m.usage.output }),
    });
    if (!text) throw new Error("summary is empty");
    return text;
  });
}
