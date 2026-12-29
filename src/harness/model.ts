/**
 * 模型：用 pi-ai 注册一个 OpenAI 兼容的供应商，harness 只拿到 Brain（模型集合、模型、每次调用的参数）。
 * 环境变量：LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL（没给就用 LLM_MODEL）。
 */
import { createModels, createProvider, type AssistantMessage, type AssistantMessageEvent, type Context, type Model, type MutableModels, type TextContent } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { contextWindowFor } from "./model-window.js";

export interface Brain {
  models: MutableModels;
  model: Model<any>;
  /** 每次调用都带上的参数，例如关掉思考 */
  options?: Record<string, unknown>;
  /** 同一个模型走 Responses 接口，只有 gpt-* 有；见 streamBrain */
  thinkingModel?: Model<any>;
  /** 这个网关没有 Responses 接口，试过一次就记住 */
  chatOnly?: boolean;
  /** 模型来自 pi-ai 的目录：推理开关和请求格式交给 pi-ai，不套网关那一套字段 */
  native?: boolean;
}

/** Responses 接口把一条回复里的「过程说明」和「最终回答」分开标 */
export const isCommentary = (c: { type: string; textSignature?: string } | undefined) => phaseOf(c) === "commentary";
function phaseOf(c: { type: string; textSignature?: string } | undefined): string | undefined {
  if (c?.type !== "text" || !c.textSignature?.startsWith("{")) return;
  try { return JSON.parse(c.textSignature).phase; } catch { return; }
}
/** GPT-5.4 常把整个回答先当过程说明写一遍，再当最终回答写一遍。两样都有、又没有调工具时，只留最终回答 */
export function finalAnswer(m: AssistantMessage): AssistantMessage {
  if (m.content.some((c) => c.type === "toolCall") || !m.content.some((c) => phaseOf(c) === "final_answer" && (c as TextContent).text.trim())) return m;
  return { ...m, content: m.content.filter((c) => !isCommentary(c)) };
}

export interface BrainStream extends AsyncIterable<AssistantMessageEvent> { result(): Promise<AssistantMessage> }

/**
 * 发一次请求。gpt-* 走 Responses 接口：Chat Completions 没有地方标过程说明和最终回答，两份会拼成一条，用户看到答了两遍
 * （2026-12-27 实测同一请求 16 次有 9 次）；它也不返回思考摘要。网关没有这个接口就退回 Chat Completions。
 * 其他模型走 Chat Completions，开推理的字段按模型给，见 thinkingOn。
 * maxRetries：turing 网关的 /responses 流偶尔在约 10 秒时断开（pi-ai 0.x 报 "Request timed out."），重试一次就好。
 */
export function streamBrain(brain: Brain, context: Context, { effort, signal }: { effort?: string; signal?: AbortSignal } = {}): BrainStream {
  const chat = () => brain.models.stream(brain.model, context, { ...brain.options, ...(effort && thinkingOn(brain.model.id, effort)), signal } as never);
  const responses = () => {
    const { onPayload: _, temperature, ...rest } = brain.options ?? {};
    return brain.models.stream(brain.thinkingModel!, context, {
      ...rest, maxRetries: 2, signal,
      ...(effort ? { reasoningEffort: effort, reasoningSummary: "auto" } : { temperature, onPayload: (p: Record<string, unknown>) => ({ ...p, reasoning: { effort: "none" } }) }),
    } as never);
  };
  const viaResponses = !brain.native && !!brain.thinkingModel && !brain.chatOnly;
  let last = brain.native ? brain.models.streamSimple(brain.model, context, { ...brain.options, ...(effort && { reasoning: effort }), signal } as never)
    : viaResponses ? responses() : chat();
  let read = false;
  async function* events() {
    read = true;
    let begun = false;
    for await (const e of last) {
      if (viaResponses && !begun && e.type === "error" && /\b(404|405|501)\b/.test(e.error.errorMessage ?? "")) {
        brain.chatOnly = true;
        last = chat();
        yield* last;
        return;
      }
      begun ||= e.type !== "start";
      yield e;
    }
  }
  return {
    [Symbol.asyncIterator]: events,
    async result() {
      if (!read) for await (const _ of events()) { /* 只要结果 */ }
      return finalAnswer(await last.result());
    },
  };
}

/** gpt-* 和 claude-* 走 reasoning_effort，其他兼容网关走 enable_thinking；发错字段会 400（Claude 不认 enable_thinking，2026-12-29 实测） */
export const isClaude = (id: string) => /(^|\/)claude-/.test(id);
export const thinkingOff = (id: string) => (/(^|\/)gpt-/.test(id) ? { reasoning_effort: "none" } : isClaude(id) ? {} : { enable_thinking: false });
/** Claude 开推理时不能再带 temperature */
const thinkingOn = (id: string, effort: string) => ({
  ...(isClaude(id) && { temperature: undefined }),
  onPayload: (p: Record<string, unknown>) => ({ ...p, ...(isClaude(id) ? { reasoning_effort: effort } : { enable_thinking: true }) }),
});
export const PI_EFFORTS = ["low", "medium", "high"];

export interface LlmConfig { baseUrl: string; apiKey: string; model: string }

/** 从环境变量读：LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL（没给就用 LLM_MODEL） */
export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const model = env.KOMO_MODEL || env.LLM_MODEL;
  if (!model || !env.LLM_BASE_URL || !env.LLM_API_KEY) return null;
  return { baseUrl: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY, model };
}

export function brainFromEnv(env: NodeJS.ProcessEnv = process.env): Brain {
  const config = llmConfigFromEnv(env);
  if (!config) throw new Error("需要 LLM_BASE_URL、LLM_API_KEY 和 KOMO_MODEL（或 LLM_MODEL）");
  return brainFrom(config);
}

/** 用一份接口设置注册 OpenAI 兼容的供应商；key 直接给，不经过环境变量（桌面版的设置页用） */
export function brainFrom({ baseUrl, apiKey, model: id }: LlmConfig): Brain {
  if (!/^https?:\/\//i.test(baseUrl)) throw new Error("接口地址要以 http:// 或 https:// 开头");
  if (!apiKey.trim()) throw new Error("缺少 API key");
  if (!id.trim()) throw new Error("缺少模型名");
  const models = createModels();
  models.setProvider(createProvider({
    id: "llm", name: "llm", baseUrl,
    auth: { apiKey: { name: "LLM API key", resolve: async () => ({ auth: { apiKey }, source: "komo settings" }) } },
    models: [{
      id, name: id, api: "openai-completions", provider: "llm", baseUrl, reasoning: false, input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: contextWindowFor(id), maxTokens: 16_384,
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false,
        // Claude 不会自动缓存，要标出来：系统提示词、工具和上一轮命中后，输入只按一折算
        ...(isClaude(id) && { cacheControlFormat: "anthropic" as const }) },
    }],
    api: openAICompletionsApi(),
  }));
  const model = models.getModel("llm", id);
  if (!model) throw new Error(`模型没注册上：${id}`);
  if (/(^|\/)gpt-/.test(id)) models.setProvider(createProvider({
    id: "llm-responses", name: "llm-responses", baseUrl,
    auth: { apiKey: { name: "LLM API key", resolve: async () => ({ auth: { apiKey }, source: "komo settings" }) } },
    models: [{ ...model, provider: "llm-responses", api: "openai-responses", reasoning: true }],
    api: openAIResponsesApi(),
  }));
  return {
    models, model, thinkingModel: models.getModel("llm-responses", id) ?? undefined,
    options: { temperature: 0, maxTokens: 16_384, onPayload: (p: Record<string, unknown>) => ({ ...p, ...thinkingOff(id) }) },
  };
}

/** 不带工具问一句，只要文字 */
export async function askBrain(brain: Brain, systemPrompt: string, text: string, signal?: AbortSignal): Promise<string> {
  const stream = streamBrain(brain, { systemPrompt, messages: [{ role: "user", content: text, timestamp: Date.now() }] }, { signal: signal ?? AbortSignal.timeout(180_000) });
  for await (const _ of stream) { /* 不需要流式 */ }
  const m = await stream.result();
  if (m.stopReason === "error" || m.stopReason === "aborted") throw new Error(m.errorMessage ?? m.stopReason);
  return m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
}
