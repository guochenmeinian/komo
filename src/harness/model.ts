/**
 * 模型：用 pi-ai 注册一个 OpenAI 兼容的供应商，harness 只拿到 Brain（模型集合、模型、每次调用的参数）。
 * 环境变量：LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL（没给就用 LLM_MODEL）。
 */
import { createModels, createProvider, type Context, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { contextWindowFor } from "./model-window.js";

export interface Brain {
  models: MutableModels;
  model: Model<any>;
  /** 每次调用都带上的参数，例如关掉思考 */
  options?: Record<string, unknown>;
  /** 打开推理时用的同一个模型：gpt-* 走 Responses 接口，Chat Completions 不返回思考摘要 */
  thinkingModel?: Model<any>;
  /** 模型来自 pi-ai 的目录：推理开关和请求格式交给 pi-ai，不套网关那一套字段 */
  native?: boolean;
}

/**
 * 发一次请求。推理关着走默认设置（最快）；开着时 gpt-* 换 Responses 接口拿思考摘要（Chat Completions 不返回思考文本），
 * 其他网关用 enable_thinking 让它回 reasoning_content。
 * maxRetries：turing 网关的 /responses 流偶尔在约 10 秒时断开（pi-ai 0.x 报 "Request timed out."），重试一次就好。
 */
export function streamBrain(brain: Brain, context: Context, { effort, signal }: { effort?: string; signal?: AbortSignal } = {}) {
  if (brain.native) return brain.models.streamSimple(brain.model, context, { ...brain.options, ...(effort && { reasoning: effort }), signal } as never);
  const { onPayload: _, temperature: __, ...rest } = brain.options ?? {};
  const [model, options] = !effort ? [brain.model, brain.options ?? {}]
    : brain.thinkingModel ? [brain.thinkingModel, { ...rest, reasoningEffort: effort, reasoningSummary: "auto", maxRetries: 2 }]
    : [brain.model, { ...rest, onPayload: (p: Record<string, unknown>) => ({ ...p, enable_thinking: true }) }];
  return brain.models.stream(model, context, { ...options, signal } as never);
}

/** gpt-* 走 reasoning_effort，其他兼容网关走 enable_thinking；发错字段会 400 */
export const thinkingOff = (id: string) => (/(^|\/)gpt-/.test(id) ? { reasoning_effort: "none" } : { enable_thinking: false });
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
      id, name: id, api: "openai-completions", provider: "llm", baseUrl, reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: contextWindowFor(id), maxTokens: 16_384,
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false },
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
