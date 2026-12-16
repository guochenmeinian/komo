/**
 * Pi 能直接接的 API 服务。地址、每个模型的窗口、推理档位和请求格式都来自 pi-ai 自带的目录，
 * 所以选「DeepSeek」只要填 key；目录里没有的服务用「自定义」填 OpenAI 兼容地址。
 *   { preset: "deepseek", apiKey, model: "deepseek-v4-pro" }  → api.deepseek.com，窗口 1000k，推理用 thinking 字段
 *   { baseUrl: "http://gateway/v1", apiKey, model: "turing/gpt-5.4-mini" } → brainFrom 的通用做法
 */
import { createModels, getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { EngineModel } from "./engines/contract.js";
import { endpointModels, type EndpointConfig } from "./engines/instances.js";
import { probeModels, type ProbeStyle } from "./engines/probe.js";
import { brainFrom, PI_EFFORTS, type Brain } from "./model.js";
import { contextWindowFor } from "./model-window.js";

interface Preset { id: string; label: string; keyUrl: string; probe?: { url?: string; style?: ProbeStyle } }

export const API_PRESETS: Preset[] = [
  { id: "openai", label: "OpenAI", keyUrl: "https://platform.openai.com/api-keys" },
  { id: "anthropic", label: "Anthropic", keyUrl: "https://platform.claude.com/settings/keys", probe: { style: "anthropic" } },
  { id: "google", label: "Google Gemini", keyUrl: "https://aistudio.google.com/apikey", probe: { style: "google" } },
  { id: "openrouter", label: "OpenRouter", keyUrl: "https://openrouter.ai/settings/keys" },
  { id: "deepseek", label: "DeepSeek", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "moonshotai-cn", label: "Kimi（国内）", keyUrl: "https://platform.moonshot.cn/console/api-keys" },
  { id: "moonshotai", label: "Kimi（国际）", keyUrl: "https://platform.moonshot.ai/console/api-keys" },
  { id: "zai-coding-cn", label: "GLM 编程套餐（国内）", keyUrl: "https://open.bigmodel.cn/usercenter/apikeys" },
  { id: "zai", label: "GLM 编程套餐（国际）", keyUrl: "https://z.ai/manage-apikey/apikey-list" },
  { id: "minimax-cn", label: "MiniMax（国内）", keyUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key", probe: { style: "anthropic" } },
  { id: "minimax", label: "MiniMax（国际）", keyUrl: "https://platform.minimax.io/user-center/basic-information/interface-key", probe: { style: "anthropic" } },
  { id: "xai", label: "xAI", keyUrl: "https://console.x.ai" },
  { id: "groq", label: "Groq", keyUrl: "https://console.groq.com/keys" },
  { id: "mistral", label: "Mistral", keyUrl: "https://console.mistral.ai/api-keys", probe: { url: "https://api.mistral.ai/v1" } },
];

const builtin = new Map(builtinProviders().map((p) => [p.id, p]));
const catalog = (preset: string) => [...builtin.get(preset)?.getModels() ?? []] as Model<Api>[];
export const presetOf = (id: string | undefined) => API_PRESETS.find((p) => p.id === id && builtin.has(p.id));
export const presetBaseUrl = (id: string) => catalog(id)[0]?.baseUrl ?? "";

export const presetViews = () => API_PRESETS.filter((p) => builtin.has(p.id))
  .map(({ id, label, keyUrl }) => ({ id, label, keyUrl, baseUrl: presetBaseUrl(id), models: catalog(id).map((m) => m.id) }));

/** 目录里有就用目录的；新出的模型照同一家的写法拼一个 */
function presetModel(preset: string, id: string): Model<Api> {
  const known = catalog(preset);
  const exact = known.find((m) => m.id === id);
  if (exact) return exact;
  const { thinkingLevelMap: _, ...like } = known[0];
  return { ...like, id, name: id, reasoning: false, contextWindow: contextWindowFor(id), maxTokens: Math.min(like.maxTokens, 16_384) } as Model<Api>;
}

export function brainForEndpoint(endpoint: EndpointConfig, id = endpoint.model): Brain {
  if (!id) throw new Error("请选择或填写模型");
  const preset = presetOf(endpoint.preset);
  if (!preset) return brainFrom({ baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, model: id });
  const models = createModels();
  models.setProvider({
    ...builtin.get(preset.id)!,
    auth: { apiKey: { name: `${preset.label} API key`, resolve: async () => ({ auth: { apiKey: endpoint.apiKey }, source: "komo settings" }) } },
  });
  return { models, model: presetModel(preset.id, id), native: true, options: {} };
}

const LEVELS = ["low", "medium", "high", "xhigh", "max"];
function effortsOf(endpoint: EndpointConfig, id: string) {
  const preset = presetOf(endpoint.preset);
  if (!preset) return PI_EFFORTS;
  const model = presetModel(preset.id, id);
  return model.reasoning ? (getSupportedThinkingLevels(model) as string[]).filter((level) => LEVELS.includes(level)) : [];
}

export const modelsForEndpoint = (endpoint: EndpointConfig): EngineModel[] =>
  endpointModels({ ...endpoint, models: endpoint.models?.length ? endpoint.models : catalog(endpoint.preset ?? "").map((m) => m.id) })
    .map((id) => ({ id, label: id, isDefault: id === endpoint.model, efforts: effortsOf(endpoint, id) }));

/** 测 key、取模型列表。预设的服务列出几百个（含向量、语音）时，只留目录认识的 */
export async function probeApi(endpoint: Pick<EndpointConfig, "preset" | "baseUrl" | "apiKey">): Promise<string[]> {
  const preset = presetOf(endpoint.preset);
  if (preset?.id === "openrouter") {
    // OpenRouter 的模型列表不看 key，得另外问一次 key 本身
    const r = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${endpoint.apiKey}` }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
    if (r.status === 401 || r.status === 403) throw new Error(`OpenRouter 不认这个 API key（HTTP ${r.status}）`);
  }
  const live = await probeModels({ baseUrl: preset?.probe?.url ?? endpoint.baseUrl, apiKey: endpoint.apiKey }, preset?.probe?.style);
  if (!preset) return live;
  const known = new Set(catalog(preset.id).map((m) => m.id));
  const usable = live.filter((id) => known.has(id));
  return usable.length ? usable : live;
}
