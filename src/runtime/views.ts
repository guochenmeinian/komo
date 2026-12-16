/** 从会话文件算出来的、只读的几种样子：左侧会话列表、可搜索的对话、一段对话的显示条目 */
import type { Message } from "@earendil-works/pi-ai";
import { stripContext } from "../harness/context.js";
import { SUMMARY_HEADER } from "../harness/history.js";
import type { Conversation } from "../memory/recall.js";
import type { HistoryItem } from "./events.js";
import type { Session, SessionStore } from "./session.js";

export interface SessionSummary { id: string; mtime: number; title: string; messages: number }

/** 定时任务和委派送进会话的消息，不是人说的话 */
function isAutomatedText(text: string) {
  return /^\[(automation |check back |wait |scheduled task |assignment )/.test(text);
}

/** 左侧会话列表：每个会话的第一句话当标题（参考 OpenManus 网页的历史任务栏） */
export function sessionList(store: SessionStore, { current, limit, hideDrafts }: { current: Session; limit: number; hideDrafts: boolean }): SessionSummary[] {
  const sessions: SessionSummary[] = [];
  for (const { id, mtime } of store.list()) {
    if (sessions.length >= limit) break;
    let title = "", messages = 0;
    try {
      const s = id === current.id ? current : store.open(id);
      messages = s.messageCount;
      if (hideDrafts && !messages) continue;
      for (const e of s.entries) {
        if (e.type !== "message" || e.message.role !== "user") continue;
        const c = e.message.content;
        const t = stripContext(typeof c === "string" ? c : c.map((x) => (x.type === "text" ? x.text : "")).join(" "))
          .replace(/^\[now: [^\]\n]*\]\s*/, "").trim(); // v1 时的旧格式：[now: 2026-12-14 周一 16:31 Asia/Shanghai]
        const brief = /^\[assignment (\S+) from conversation [^\]]*\]\n(.*)/.exec(t);
        if (brief) { title = `委派 ${brief[1]} · ${brief[2]}`.slice(0, 40); break; }
        if (t && !isAutomatedText(t) && !t.startsWith(SUMMARY_HEADER)) { title = t.split("\n")[0].slice(0, 40); break; }
      }
    } catch { /* 坏掉的会话文件只显示 id */ }
    sessions.push({ id, mtime: mtime.getTime(), title, messages });
  }
  return sessions;
}

/** 存着的会话的消息（给 session_search 和召回）；最近 200 段 */
export function conversations(store: SessionStore, current: Session): Conversation[] {
  const out: Conversation[] = [];
  for (const { id } of store.list().slice(0, 200)) {
    let s;
    try { s = id === current.id ? current : store.open(id); } catch { continue; }
    const messages = s.entries.flatMap((e) => {
      if (e.type !== "message" || (e.message.role !== "user" && e.message.role !== "assistant")) return [];
      const c = e.message.content;
      const text = stripContext(typeof c === "string" ? c : c.map((x) => (x.type === "text" ? x.text : "")).join("\n")).trim();
      return text ? [{ id: e.id, ts: e.ts, role: e.message.role, text }] : [];
    });
    if (messages.length) out.push({ id, messages });
  }
  return out;
}

/** 会话摊平成显示用的条目：折叠过的先放摘要 */
export function history(session: Session): HistoryItem[] {
  const out: HistoryItem[] = [];
  const results = new Map<string, { ok: boolean; output: string }>();
  const msgs: Message[] = session.view().messages;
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
    }
  }
  return out;
}
