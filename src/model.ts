/**
 * 模型：用 pi-ai 注册一个 OpenAI 兼容的供应商，harness 只拿到 Brain（模型集合、模型、每次调用的参数）。
 * 环境变量：LLM_BASE_URL、LLM_API_KEY、KOMO_MODEL（没给就用 LLM_MODEL）。
 */
import { createModels, createProvider, envApiKeyAuth, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

export interface Brain {
  models: MutableModels;
  model: Model<any>;
  /** 每次调用都带上的参数，例如关掉思考 */
  options?: Record<string, unknown>;
}

/** gpt-* 走 reasoning_effort，其他兼容网关走 enable_thinking；发错字段会 400 */
export const thinkingOff = (id: string) => (/(^|\/)gpt-/.test(id) ? { reasoning_effort: "none" } : { enable_thinking: false });

export function brainFromEnv(env: NodeJS.ProcessEnv = process.env): Brain {
  const id = env.KOMO_MODEL || env.LLM_MODEL;
  const baseUrl = env.LLM_BASE_URL;
  if (!id || !baseUrl || !env.LLM_API_KEY) throw new Error("需要 LLM_BASE_URL、LLM_API_KEY 和 KOMO_MODEL（或 LLM_MODEL）");
  const models = createModels();
  models.setProvider(createProvider({
    id: "llm", name: "llm", baseUrl,
    auth: { apiKey: envApiKeyAuth("LLM API key", ["LLM_API_KEY"]) },
    models: [{
      id, name: id, api: "openai-completions", provider: "llm", baseUrl, reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 16_384,
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false },
    }],
    api: openAICompletionsApi(),
  }));
  const model = models.getModel("llm", id);
  if (!model) throw new Error(`模型没注册上：${id}`);
  return {
    models, model,
    options: { temperature: 0, maxTokens: 16_384, onPayload: (p: Record<string, unknown>) => ({ ...p, ...thinkingOff(id) }) },
  };
}
