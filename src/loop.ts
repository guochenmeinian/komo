/**
 * agent 循环：调模型 → 有工具调用就执行、把结果塞回去再调 → 没有工具调用就是这一轮的回复。
 *
 *   history   之前几轮的消息（用户、助手、工具结果），这一轮接着往后加
 *   context   可变段，拼在这一轮用户消息前面（例如当前时间）；trace 的输入只记用户原话
 *   maxSteps  一轮最多调几次模型，防止来回调工具停不下来
 *   onEvent   文本增量和工具开始、结束，给命令行或网页实时显示
 *
 * 工具出错不中断：错误信息作为工具结果交回模型，让它换个参数再试。
 * permit 给了就在执行前问一次（见 permission.ts）；用户拒绝也作为错误结果交回模型。
 * 工具结果超过 MAX_TOOL_CHARS 截断，避免一次大输出把上下文撑满。
 */
import { validateToolCall, type AssistantMessage, type Message, type ToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import type { Brain } from "./model.js";
import type { PermitResult } from "./permission.js";
import { toTool, type ToolContext, type ToolDef } from "./tools.js";
import { inSpan, json, traceIdOf } from "./trace.js";

export const MAX_TOOL_CHARS = 16_000;

export type TurnEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_end"; id: string; name: string; ok: boolean; output: string };

export interface TurnInput {
  brain: Brain;
  system: string;
  history: Message[];
  user: string;
  context?: string;
  tools: ToolDef[];
  maxSteps?: number;
  sessionId?: string;
  /** 记到 trace 上，方便在 Langfuse 里筛：metadata 例如 {mode: "auto"}，tags 例如 ["schedule"] */
  metadata?: Record<string, string | number>;
  tags?: string[];
  onEvent?: (e: TurnEvent) => void;
  /** 执行工具前的权限检查；不给就都直接执行 */
  permit?: (tool: ToolDef, args: unknown) => Promise<PermitResult>;
  signal?: AbortSignal;
  now?: () => Date;
}

export interface TurnUsage { input: number; cacheRead: number; output: number }

export interface TurnResult {
  /** 这一轮结束后的完整历史（含之前的），下一轮直接传回来 */
  messages: Message[];
  reply: string;
  steps: number;
  stop: "done" | "max_steps" | "error" | "aborted";
  error?: string;
  usage: TurnUsage;
  traceId: string;
}

export const textOf = (m: AssistantMessage) => m.content.filter((c) => c.type === "text").map((c) => c.text).join("");

export function runTurn(input: TurnInput): Promise<TurnResult> {
  return inSpan("turn", {
    "langfuse.trace.name": "turn", "langfuse.session.id": input.sessionId, "session.id": input.sessionId,
    "langfuse.trace.input": input.user, "langfuse.observation.type": "agent",
    ...Object.fromEntries(Object.entries(input.metadata ?? {}).map(([k, v]) => [`langfuse.trace.metadata.${k}`, v])),
    ...(input.tags?.length ? { "langfuse.trace.tags": input.tags } : {}),
  }, async (span) => {
    const r = await loop(input, traceIdOf(span));
    span.setAttribute("langfuse.trace.output", r.reply || r.error || "");
    span.setAttribute("langfuse.observation.output", r.reply || r.error || "");
    return r;
  });
}

async function loop(input: TurnInput, traceId: string): Promise<TurnResult> {
  const { brain, tools } = input;
  const maxSteps = input.maxSteps ?? 12;
  const content = input.context ? `${input.context}\n${input.user}` : input.user;
  const messages: Message[] = [...input.history, { role: "user", content, timestamp: Date.now() }];
  const usage: TurnUsage = { input: 0, cacheRead: 0, output: 0 };
  const ctx: ToolContext = { now: input.now ?? (() => new Date()), signal: input.signal };
  const piTools = tools.map(toTool);
  const done = (stop: TurnResult["stop"], steps: number, reply = "", error?: string): TurnResult =>
    ({ messages, reply, steps, stop, usage, traceId, ...(error ? { error } : {}) });

  for (let step = 1; step <= maxSteps; step++) {
    const reply = await generate(input, messages, piTools, step);
    messages.push(reply);
    usage.input += reply.usage.input;
    usage.cacheRead += reply.usage.cacheRead;
    usage.output += reply.usage.output;
    if (reply.stopReason === "aborted") return done("aborted", step);
    if (reply.stopReason === "error") return done("error", step, "", reply.errorMessage ?? "model error");
    const calls = reply.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (!calls.length) return done("done", step, textOf(reply));
    for (const call of calls) messages.push(await callTool(input, call, ctx, piTools, step));
  }
  return done("max_steps", maxSteps, "", `stopped after ${maxSteps} model calls`);
}

/** 一次模型调用 = 一个 generation 观测 */
function generate(input: TurnInput, messages: Message[], piTools: ReturnType<typeof toTool>[], step: number): Promise<AssistantMessage> {
  const { brain } = input;
  return inSpan("generation", {
    "langfuse.observation.type": "generation", "langfuse.observation.model.name": brain.model.id,
    "gen_ai.request.model": brain.model.id, "komo.step": step,
    "langfuse.observation.input": json([{ role: "system", content: input.system }, ...messages], 60_000),
  }, async (span) => {
    const s = brain.models.stream(brain.model, { systemPrompt: input.system, messages, tools: piTools },
      { ...brain.options, signal: input.signal } as never);
    let first = true;
    for await (const e of s) {
      if (e.type === "text_delta") {
        if (first) { span.setAttribute("langfuse.observation.completion_start_time", new Date().toISOString()); first = false; }
        input.onEvent?.({ type: "text", delta: e.delta });
      }
    }
    const m = await s.result();
    span.setAttributes({
      "langfuse.observation.output": json(m.content),
      // pi-ai 的 usage.input 已经不含缓存命中的部分，不要再减 cacheRead
      "langfuse.observation.usage_details": JSON.stringify({ input: m.usage.input, input_cached_tokens: m.usage.cacheRead, output: m.usage.output }),
      "gen_ai.usage.input_tokens": m.usage.input + m.usage.cacheRead, "gen_ai.usage.output_tokens": m.usage.output,
    });
    if (m.stopReason === "error") {
      span.setAttributes({ "langfuse.observation.level": "ERROR", "langfuse.observation.status_message": (m.errorMessage ?? "").slice(0, 500) });
    }
    return m;
  });
}

/** 一次工具调用 = 一个 tool 观测 */
function callTool(input: TurnInput, call: ToolCall, ctx: ToolContext, piTools: ReturnType<typeof toTool>[], step: number): Promise<ToolResultMessage> {
  return inSpan(`tool ${call.name}`, {
    "langfuse.observation.type": "tool", "gen_ai.tool.name": call.name, "komo.step": step,
    "langfuse.observation.input": json(call.arguments),
    "langfuse.observation.metadata.source": input.tools.find((t) => t.name === call.name)?.source ?? "builtin",
  }, async (span) => {
    input.onEvent?.({ type: "tool_start", id: call.id, name: call.name, args: call.arguments });
    let ok = true;
    let text: string;
    try {
      const tool = input.tools.find((t) => t.name === call.name);
      if (!tool) throw new Error(`unknown tool: ${call.name}`);
      const args = validateToolCall(piTools, call);
      if (input.permit) {
        const p = await input.permit(tool, args);
        span.setAttributes({ "langfuse.observation.metadata.permission": p.verdict, "langfuse.observation.metadata.risk": p.risk });
        if (!p.allowed) throw new Error("the user denied this action. Do not retry it; tell the user what you wanted to do and ask how to proceed.");
      }
      text = String(await tool.run(args, ctx));
    } catch (e) {
      ok = false;
      text = `Error: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (text.length > MAX_TOOL_CHARS) text = `${text.slice(0, MAX_TOOL_CHARS)}\n… [truncated ${text.length - MAX_TOOL_CHARS} chars]`;
    span.setAttribute("langfuse.observation.output", json(text, 8000));
    if (!ok) span.setAttribute("langfuse.observation.level", "WARNING");
    input.onEvent?.({ type: "tool_end", id: call.id, name: call.name, ok, output: text });
    return { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text }], isError: !ok, timestamp: Date.now() };
  });
}
