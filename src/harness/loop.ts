/**
 * agent 循环：调模型 → 有工具调用就执行、把结果塞回去再调 → 没有工具调用就是这一轮的回复。
 *
 *   history   之前几轮的消息（用户、助手、工具结果），这一轮接着往后加
 *   context   可变段，拼在这一轮用户消息前面（例如当前时间）；trace 的输入只记用户原话
 *   maxSteps  一轮最多调几次模型，防止来回调工具停不下来
 *   effort    推理强度；不给就关掉思考（最快）
 *   onEvent   文本增量和工具开始、结束，给命令行或网页实时显示
 *   onMessage 这一轮新加的每条消息（用户消息、助手回复、工具结果、插话），按加入的顺序
 *   steering  每次调模型之前取走等着插进来的用户消息；模型给出最终回复时 final=true 再取一次，有插话就接着跑，没有就到此为止
 *
 * 同一次回复里连着的只读工具并行跑，遇到写操作就按顺序一个个来。
 * 工具出错不中断：错误信息作为工具结果交回模型，让它换个参数再试。
 * permit 给了就在执行前问一次（见 tools/permission.ts）；用户拒绝也作为错误结果交回模型。
 * 工具结果超过 MAX_TOOL_CHARS 截断，避免一次大输出把上下文撑满。
 */
import { validateToolCall, type AssistantMessage, type Message, type ToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { hideClipPaths } from "./context.js";
import { isClaude, isCommentary, streamBrain, type Brain } from "./model.js";
import { riskOf, type PermitResult } from "../tools/permission.js";
import { MAX_TOOL_CHARS, toTool, type ToolContext, type ToolDef } from "../tools/tool.js";
import { inSpan, json, traceIdOf } from "../shared/trace.js";

/** 网关偶尔一个字都不回、一直挂着（实测一句 "halo" 等了 30 秒）；这么久没动静就取消重发一次 */
const FIRST_EVENT_MS = Number(process.env.KOMO_FIRST_EVENT_MS) || 20_000;
/** 网关把 Claude 的工具参数攒齐了才发，写一份 78 小节的谱中间会安静几十秒；已经开始响应就多等一会 */
const CLAUDE_QUIET_MS = 100_000;
/** 单次生成的总时限。Claude 要容得下一次静默加一次重发，再加写完整首谱的时间 */
const totalMs = (id: string) => Number(process.env.KOMO_GENERATION_TIMEOUT_MS) || (isClaude(id) ? 300_000 : 120_000);

export type TurnEvent =
  /** replace：前面流出去的是过程说明，正式回答从这里重新开始 */
  | { type: "text"; delta: string; replace?: true }
  | { type: "thinking"; delta: string }
  | { type: "tool_start"; id: string; name: string; args: unknown }
  | { type: "tool_running"; id: string }
  | { type: "tool_end"; id: string; name: string; ok: boolean; output: string };

export interface TurnInput {
  brain: Brain;
  system: string;
  history: Message[];
  user: string;
  modelText?: string;
  images?: { data: string }[];
  context?: string;
  tools: ToolDef[];
  maxSteps?: number;
  /** Wall clock for one generation, including its first-event retry. Tools run outside this budget. */
  generationTimeoutMs?: number;
  effort?: string;
  sessionId?: string;
  /** 记到 trace 上，方便在 Langfuse 里筛：metadata 例如 {mode: "auto"}，tags 例如 ["schedule"] */
  metadata?: Record<string, string | number>;
  tags?: string[];
  onEvent?: (e: TurnEvent) => void;
  onMessage?: (m: Message) => void;
  steering?: (final: boolean) => string[];
  /** 执行工具前的权限检查；不给就都直接执行 */
  permit?: (tool: ToolDef, args: unknown, itemId?: string) => Promise<PermitResult>;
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
  const { tools } = input;
  const maxSteps = input.maxSteps ?? 12;
  const content = input.context ? `${input.context}\n${input.user}` : input.user;
  const messages: Message[] = [...input.history];
  const add = (m: Message) => { messages.push(m); input.onMessage?.(m); };
  const steer = (final = false) => {
    const texts = input.steering?.(final) ?? [];
    for (const text of texts) add({ role: "user", content: text, timestamp: Date.now() });
    return texts.length > 0;
  };
  add({ role: "user", content, timestamp: Date.now() });
  const usage: TurnUsage = { input: 0, cacheRead: 0, output: 0 };
  const imagesByCall=new Map<string,string>();
  const ctx: ToolContext = { now: input.now ?? (() => new Date()), signal: input.signal };
  const piTools = tools.map(toTool);
  const done = (stop: TurnResult["stop"], steps: number, reply = "", error?: string): TurnResult =>
    ({ messages, reply, steps, stop, usage, traceId, ...(error ? { error } : {}) });

  for (let step = 1; step <= maxSteps; step++) {
    if (step > 1) steer();
    const ms = input.generationTimeoutMs ?? totalMs(input.brain.model.id);
    const deadline = AbortSignal.timeout(Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 120_000);
    const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
    if (signal.aborted) return done("aborted", step);
    let cancel!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once:true });
    });
    let reply: AssistantMessage;
    try {
      reply = await Promise.race([generate({ ...input, signal }, messages, piTools, step, imagesByCall), interrupted]);
      signal.throwIfAborted();
    } catch (error) {
      if (input.signal?.aborted) return done("aborted", step);
      if (deadline.aborted) return done("error", step, "", "模型单次生成超时，已停止。请缩小范围或降低推理强度后重试。");
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    add(reply);
    usage.input += reply.usage.input;
    usage.cacheRead += reply.usage.cacheRead;
    usage.output += reply.usage.output;
    if (reply.stopReason === "aborted") return done("aborted", step);
    if (reply.stopReason === "error") return done("error", step, "", reply.errorMessage ?? "model error");
    const calls = reply.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (!calls.length) {
      if (step < maxSteps && steer(true)) continue;
      return done("done", step, textOf(reply));
    }
    for (const batch of readBatches(calls, tools)) {
      for (const r of await Promise.all(batch.map((call) => callTool(input, call, {...ctx,image:data=>{
        if(!input.brain.model.input.includes("image")) throw Error("当前模型不支持读图");
        if(imagesByCall.size>=8) throw Error("本轮工具读图已达 8 张，请下一轮继续");
        imagesByCall.set(call.id,data);
      }}, piTools, step)))) add(r);
    }
  }
  return done("max_steps", maxSteps, "", `stopped after ${maxSteps} model calls`);
}

function readBatches(calls: ToolCall[], tools: ToolDef[]): ToolCall[][] {
  const isRead = (call: ToolCall) => {
    const tool = tools.find((t) => t.name === call.name);
    try { return !!tool && riskOf(tool, call.arguments) === "read"; } catch { return false; }
  };
  const batches: ToolCall[][] = [];
  for (const call of calls) {
    const last = batches.at(-1);
    if (last && isRead(call) && isRead(last[0])) last.push(call);
    else batches.push([call]);
  }
  return batches;
}

/** 一次模型调用 = 一个 generation 观测 */
function generate(input: TurnInput, messages: Message[], piTools: ReturnType<typeof toTool>[], step: number, images:Map<string,string>): Promise<AssistantMessage> {
  const { brain } = input;
  return inSpan("generation", {
    "langfuse.observation.type": "generation", "langfuse.observation.model.name": brain.model.id,
    "gen_ai.request.model": brain.model.id, "komo.step": step,
    "langfuse.observation.input": json([{ role: "system", content: input.system }, ...messages], 60_000),
  }, async (span) => {
    let m: AssistantMessage | undefined;
    // Attach only to this turn and only on the wire, after trace serialization.
    let request = messages.map((m,i) => {
      if(m.role!=="user" || typeof m.content!=="string") return m;
      const content=i===input.history.length && input.modelText!==undefined
        ? (input.context ? input.context+"\n" : "")+input.modelText : m.content;
      return {...m,content:hideClipPaths(content)};
    });
    request=request.map((m,i)=>{
      if(i<input.history.length || m.role!=="toolResult" || m.isError) return m;
      const data=images.get(m.toolCallId);
      return data ? {...m,content:[...m.content,{type:"image" as const,mimeType:"image/png",data}]} : m;
    });
    if (input.images?.length) {
      if (!brain.model.input.includes("image")) throw Error("当前模型不支持读图，请切换到支持图片的模型");
      const index = input.history.length;
      const user = request[index];
      if (user.role !== "user" || typeof user.content !== "string") throw Error("未找到谱面对应的问题");
      request[index] = { ...user, content: [
        { type: "text", text: user.content },
        ...input.images.map(({ data }) => ({ type: "image" as const, mimeType: "image/png", data })),
      ] };
    }
    for (let attempt = 1; !m; attempt++) {
      const stalled = new AbortController();
      let waited = FIRST_EVENT_MS, timer = setTimeout(() => stalled.abort(), waited);
      const signal = input.signal ? AbortSignal.any([input.signal, stalled.signal]) : stalled.signal;
      try {
        const s = streamBrain(brain, { systemPrompt: input.system, messages: request, tools: piTools }, { effort: input.effort, signal });
        let first = true, commentary = false;
        for await (const e of s) {
          input.signal?.throwIfAborted();
          if (e.type !== "start") clearTimeout(timer);
          else if (isClaude(brain.model.id)) { clearTimeout(timer); waited = Math.max(waited, CLAUDE_QUIET_MS); timer = setTimeout(() => stalled.abort(), waited); }
          if (e.type === "text_delta") {
            if (first) { span.setAttribute("langfuse.observation.completion_start_time", new Date().toISOString()); first = false; }
            input.onEvent?.({ type: "text", delta: e.delta, ...(commentary && { replace: true as const }) });
            commentary = false;
          } else if (e.type === "text_end") commentary = isCommentary(e.partial.content[e.contentIndex]);
          else if (e.type === "thinking_delta") input.onEvent?.({ type: "thinking", delta: e.delta });
        }
        const r = await s.result();
        if (stalled.signal.aborted && !input.signal?.aborted && attempt < 2) span.setAttribute("komo.stalled_retry", true);
        else if (filtered(r) && !r.content.length && attempt < 2) span.setAttribute("komo.filtered_retry", true);
        else m = stalled.signal.aborted && !input.signal?.aborted
          ? { ...r, stopReason: "error", errorMessage: `模型 ${waited / 1000} 秒没有回应，重发一次也一样` }
          : filtered(r) ? { ...r, errorMessage: "模型服务的内容审核拦下了这次回复，可能是误判。可以重试，或换个说法、换个模型。" } : r;
      } finally { clearTimeout(timer); }
    }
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

const filtered = (m: AssistantMessage) => m.stopReason === "error" && /content_filter/.test(m.errorMessage ?? "");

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
        const p = await input.permit(tool, args, call.id);
        span.setAttributes({ "langfuse.observation.metadata.permission": p.verdict, "langfuse.observation.metadata.risk": p.risk });
        if (!p.allowed) throw new Error("the user denied this action. Do not retry it; tell the user what you wanted to do and ask how to proceed.");
      }
      ctx.signal?.throwIfAborted();
      input.onEvent?.({ type: "tool_running", id: call.id });
      text = String(await tool.run(args, { ...ctx, callId: call.id }));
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
