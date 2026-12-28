/** App 发给界面的事件，和界面显示历史用的条目 */
import type { TurnUsage } from "../engines/contract.js";
import type { CompactResult } from "../harness/compact.js";
import type { SkillEvent } from "../memory/skills.js";
import type { MemoryEvent } from "../memory/store.js";
import type { Answer, Mode, Risk } from "../tools/permission.js";
import type { Due } from "./schedule.js";

export type Channel = "cli" | "web" | "desktop";

export interface Approval { id: string; tool: string; args: unknown; risk: Risk; mode: Mode; itemId?: string; once?: boolean }

export type AppEvent = { turnId?: string; sessionId?: string } & (
  | { type: "input"; text: string; merged: number }
  | { type: "turn_start"; kind: "user" | "task"; user: string; due?: Due; merged: number; note?: string }
  | { type: "text"; delta: string; replace?: true }
  | { type: "thinking"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_running"; id: string }
  | { type: "tool_end"; id: string; name: string; args: unknown; ok: boolean; output: string }
  | ({ type: "approval" } & Approval)
  | { type: "approval_done"; id: string; answer: Answer }
  | { type: "turn_end"; steps: number; ms: number; usage: TurnUsage; context: number; contextLimit: number; traceId: string; stop: string; error?: string }
  | { type: "status"; label: string | null }
  | { type: "compact"; result: CompactResult; force: boolean }
  | { type: "error"; message: string }
  | { type: "memory"; event: MemoryEvent }
  | { type: "skill"; event: SkillEvent }
  /** 简报里多了几条；第一条的标题给系统通知用 */
  | { type: "brief"; count: number; title: string }
  | { type: "state" });

/** 网页显示历史用：把会话里的消息摊平成一条条 */
export type HistoryItem =
  | { role: "user" | "task" | "assistant" | "summary"; text: string; timestamp?: number }
  | { role: "tool"; id: string; name: string; args: unknown; ok: boolean; output: string };
