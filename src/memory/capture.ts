/** 对话安静下来后自动整理记忆：模型给候选，每条都要有用户原话作证才写进去。什么时候触发见 runtime/capture-queue.ts */
import { CAPTURE_SYSTEM } from "../harness/prompts/memory-capture.js";
import { streamBrain, type Brain } from "../harness/model.js";
import { inSpan, json } from "../shared/trace.js";
import { today, type Memory, type MemoryEvent } from "./store.js";

/** 原话检查：去掉空白后，quote 必须是用户某句话的子串，至少 2 个字 */
export function quoteFound(quote: string, userTexts: string[]): boolean {
  const q = quote.replace(/\s+/g, "");
  if (q.length < 2) return false;
  return userTexts.some((t) => t.replace(/\s+/g, "").includes(q));
}

interface Candidate { text?: unknown; evidence?: unknown; until?: unknown; topic?: unknown; topicTitle?: unknown; topicDescription?: unknown; topicAliases?: unknown; confidence?: unknown }

function parseCandidates(s: string): Candidate[] {
  const i = s.indexOf("["), j = s.lastIndexOf("]");
  const invalid = new Error("没有收到有效的记忆列表");
  if (i < 0 || j < i) throw invalid;
  let v: unknown;
  try { v = JSON.parse(s.slice(i, j + 1)); } catch { throw invalid; }
  if (!Array.isArray(v) || v.some((x) => !x || typeof x !== "object" || Array.isArray(x))) throw invalid;
  return v.slice(0, 8);
}

/** 一段安静下来的对话里攒下的几轮 */
export interface CaptureTurn { user: string; reply: string }
export interface ExtractInput { brain: Brain; memory: Memory; turns: CaptureTurn[]; sessionId?: string; signal?: AbortSignal; now?: Date }

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** 对话安静下来后抽取：一次不带工具的模型调用读这段的几轮，候选逐条过置信度和原话检查。Langfuse 里是一条 memory trace */
export function extractMemories(input: ExtractInput): Promise<MemoryEvent[]> {
  const { brain, memory } = input;
  const now = input.now ?? new Date();
  return inSpan("memory", {
    "langfuse.trace.name": "memory", "langfuse.session.id": input.sessionId, "session.id": input.sessionId,
    "langfuse.observation.type": "span", "langfuse.trace.input": json(input.turns.map((t) => t.user)),
  }, async (span) => {
    const topics = memory.topics().map((t) => `- ${t.name}: ${t.meta.title ?? ""} ${t.meta.description ?? ""}`).join("\n") || "(none yet)";
    const prompt = `Today is ${today(now)}.\n\nThe notebook already holds:\n${memory.block()}\n\nExisting topics:\n${topics}\n\nThe exchanges, oldest first:\n${input.turns.map((t) => `[Person]\n${t.user}\n\n[komo]\n${t.reply.slice(0, 1500)}`).join("\n\n")}`;
    const raw = await inSpan("generation", {
      "langfuse.observation.type": "generation", "langfuse.observation.model.name": brain.model.id, "gen_ai.request.model": brain.model.id,
      "langfuse.observation.input": json([{ role: "system", content: CAPTURE_SYSTEM }, { role: "user", content: prompt }]),
    }, async (g) => {
      const s = streamBrain(brain, { systemPrompt: CAPTURE_SYSTEM, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] }, { signal: input.signal });
      for await (const _ of s) { /* 不需要流式 */ }
      const m = await s.result();
      if (m.stopReason === "error" || m.stopReason === "aborted") throw new Error(`memory capture failed: ${m.errorMessage ?? m.stopReason}`);
      const text = m.content.filter((c) => c.type === "text").map((c) => c.text).join("");
      g.setAttributes({
        "langfuse.observation.output": text,
        "langfuse.observation.usage_details": JSON.stringify({ input: m.usage.input, input_cached_tokens: m.usage.cacheRead, output: m.usage.output }),
      });
      return text;
    });

    const events: MemoryEvent[] = [];
    const session = input.sessionId?.replace(/^\w+:/, "");
    for (const c of parseCandidates(raw)) {
      const text = str(c.text), quote = str(c.evidence);
      if (!text || (typeof c.confidence === "number" && c.confidence < 0.6)) continue;
      if (!quoteFound(quote, input.turns.map((t) => t.user))) {
        events.push({ type: "rejected", text, quote, reason: "evidence not found in the person's words", via: "extract" });
        continue;
      }
      const until = /^\d{4}-\d{2}-\d{2}$/.test(str(c.until)) && str(c.until) >= today(now) ? str(c.until) : undefined;
      const aliases = Array.isArray(c.topicAliases) ? c.topicAliases.filter((a): a is string => typeof a === "string").slice(0, 5) : undefined;
      const fact = memory.append(text, { session, until, topic: str(c.topic) || undefined, meta: { title: str(c.topicTitle) || undefined, description: str(c.topicDescription) || undefined, aliases } }, now);
      if (fact) events.push({ type: "added", fact: { ...fact, quote }, via: "extract" });
    }
    span.setAttributes({
      "langfuse.trace.output": json(events), "langfuse.observation.output": json(events),
      "komo.memory.added": events.filter((e) => e.type === "added").length,
      "komo.memory.rejected": events.filter((e) => e.type === "rejected").length,
    });
    return events;
  });
}
