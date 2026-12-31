/** 从会话文件算出来的、只读的几种样子：左侧会话列表、可搜索的对话、一段对话的显示条目 */
import { opening } from "./title.js";
import type { Message } from "@earendil-works/pi-ai";
import { stripContext } from "../harness/context.js";
import { SUMMARY_HEADER } from "../harness/history.js";
export interface Conversation { id: string; messages: { id: string; ts: number; role: string; text: string }[] }
import type { HistoryItem } from "./events.js";
import type { Session, SessionStore } from "./session.js";

export interface SessionSummary { id: string; mtime: number; title: string; messages: number }

/** 定时任务和委派送进会话的消息，不是人说的话 */
function isAutomatedText(text: string) {
  return /^\[(automation |check back |wait |scheduled task |assignment )/.test(text);
}

// 每次状态推送、记忆召回和侧栏检索共用。缓存可见文本，不保留工具输出和附件数据。
type FileInfo = ReturnType<SessionStore["list"]>[number];
type Projection = { revision: string; summary: SessionSummary; conversation: Conversation };
const indices = new WeakMap<SessionStore, Map<string, Projection>>();

function project(store: SessionStore, file: FileInfo, current?: Session): Projection {
  const { id, revision, mtime } = file;
  let index = indices.get(store);
  if (!index) indices.set(store, index = new Map());
  const cached = index.get(id);
  if (cached?.revision === revision && current?.id !== id) return cached;
  const s = current?.id === id ? current : store.open(id);
  const messages: Conversation["messages"] = [];
  let title = "";
  for (const e of s.entries) {
    if (e.type === "title") { title = e.title; continue; }
    if (e.type !== "message" || !["user", "assistant"].includes(e.message.role)) continue;
    const c = e.message.content;
    const text = stripContext(typeof c === "string" ? c : c.map((x) => x.type === "text" ? x.text : "").join("\n")).trim();
    if (!text) continue;
    messages.push({ id: e.id, ts: e.ts, role: e.message.role, text });
    if (title || e.message.role !== "user") continue;
    const t = text.replace(/^\[now: [^\]\n]*\]\s*/, "").trim();
    const brief = /^\[assignment (\S+) from conversation [^\]]*\]\n(.*)/.exec(t);
    if (brief) title = `委派 ${brief[1]} · ${brief[2]}`.slice(0, 40);
    else if (!isAutomatedText(t) && !t.startsWith(SUMMARY_HEADER)) title = opening(t);
  }
  const summary = { id, mtime: mtime.getTime(), title, messages: s.messageCount };
  const result = { revision, summary, conversation: { id, messages } };
  if (current?.id !== id) {
    if (index.size >= 200 && !cached) index.delete(index.keys().next().value!);
    index.set(id, result);
  }
  return result;
}

export function sessionList(store: SessionStore, { current, limit, hideDrafts }: { current: Session; limit: number; hideDrafts: boolean }): SessionSummary[] {
  const sessions: SessionSummary[] = [];
  for (const file of store.list()) {
    if (sessions.length >= limit) break;
    try {
      const { summary } = project(store, file, current);
      if (!hideDrafts || summary.messages) sessions.push(summary);
    } catch { sessions.push({ id: file.id, mtime: file.mtime.getTime(), title: "", messages: 0 }); }
  }
  return sessions;
}

export function conversations(store: SessionStore, current: Session): Conversation[] {
  const out: Conversation[] = [];
  for (const file of store.list().slice(0, 200)) {
    try {
      const { conversation } = project(store, file, current);
      if (conversation.messages.length) out.push(conversation);
    } catch { continue; }
  }
  return out;
}

/** 侧栏按空格拆词，顺序不限。只发命中摘要给桌面，不把历史正文放进每次快照。 */
export async function searchSessions(store: SessionStore, query: string, signal?: AbortSignal) {
  const terms = query.normalize("NFKC").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits: (SessionSummary & { excerpt: string })[] = [];
  if (!terms.length) return hits;
  for (const file of store.list()) {
    await new Promise<void>((resume) => setImmediate(resume));
    if (signal?.aborted || hits.length >= 50) break;
    try {
      const { summary, conversation } = project(store, file);
      if (!summary.messages) continue;
      const heading = `${summary.id} ${summary.title}`.normalize("NFKC").toLowerCase();
      const missing = terms.filter((word) => !heading.includes(word));
      let excerpt = "";
      if (missing.length) {
        for (const m of conversation.messages) {
          const line = m.text.normalize("NFKC").replace(/\s+/g, " "), lower = line.toLowerCase();
          if (!missing.every((word) => lower.includes(word))) continue;
          const first = missing.reduce((at, word) => Math.min(at, lower.indexOf(word)), line.length);
          const start = Math.max(0, first - 12);
          excerpt = (start ? "…" : "") + line.slice(start, start + 70);
          break;
        }
        if (!excerpt) continue;
      }
      hits.push({ ...summary, excerpt });
    } catch { continue; }
  }
  return hits;
}

/** 会话摊平成显示用的条目：折叠过的先放摘要 */
export function history(session: Session): HistoryItem[] {
  const out: HistoryItem[] = [];
  const results = new Map<string, { ok: boolean; output: string }>();
  const view = session.view(), replaced = session.replacedTurns();
  const msgs: Message[] = [...view.messages.slice(0, view.messages.length - view.kept.length),
    ...view.kept.filter((e) => !e.turnId || !replaced.has(e.turnId)).map((e) => e.message)];
  for (const m of msgs) {
    if (m.role === "toolResult") results.set(m.toolCallId, { ok: !m.isError, output: m.content.map((c) => (c.type === "text" ? c.text : "")).join("") });
  }
  for (const m of msgs) {
    if (m.role === "user") {
      const text = stripContext(typeof m.content === "string" ? m.content : m.content.map((c) => (c.type === "text" ? c.text : "")).join("\n"));
      if (text.startsWith(SUMMARY_HEADER)) out.push({ role: "summary", text: text.slice(SUMMARY_HEADER.length).trim() });
      else out.push({ role: isAutomatedText(text) ? "task" : "user", text, timestamp: m.timestamp });
    } else if (m.role === "assistant") {
      for (const c of m.content) {
        if (c.type === "text" && c.text.trim()) out.push({ role: "assistant", text: c.text, timestamp: m.timestamp });
        if (c.type === "toolCall") out.push({ role: "tool", id: c.id, name: c.name, args: c.arguments, ...(results.get(c.id) ?? { ok: false, output: "(没有结果)" }) });
      }
      // 有的服务把手动停止也报成 error
      if (m.stopReason === "aborted" || (m.stopReason === "error" && /\babort(ed)?\b/i.test(m.errorMessage ?? ""))) out.push({ role: "stopped", text: "本轮已停止" });
      else if (m.stopReason === "error") out.push({ role: "failed", text: m.errorMessage || "模型没有返回结果" });
    }
  }
  return out;
}
