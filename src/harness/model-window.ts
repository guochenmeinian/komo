/**
 * 一个模型的输入最多能放多少 token。网关的 /models 不报窗口，所以按模型名查 pi-ai 自带的目录：
 *   turing/gpt-5.4-mini        去掉网关前缀 → gpt-5.4-mini → 272k
 *   deepseek-v4-pro-0813       目录里没有这个日期版 → 去掉日期 → deepseek-v4-pro → 1000k
 *   my-own-model               查不到 → 128k；可以用 KOMO_CONTEXT_WINDOW 指定
 */
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { DEEPSEEK_MODELS } from "@earendil-works/pi-ai/providers/deepseek.models";
import { GOOGLE_MODELS } from "@earendil-works/pi-ai/providers/google.models";
import { MINIMAX_MODELS } from "@earendil-works/pi-ai/providers/minimax.models";
import { MOONSHOTAI_MODELS } from "@earendil-works/pi-ai/providers/moonshotai.models";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";
import { QWEN_TOKEN_PLAN_MODELS } from "@earendil-works/pi-ai/providers/qwen-token-plan.models";
import { XAI_MODELS } from "@earendil-works/pi-ai/providers/xai.models";
import { ZAI_MODELS } from "@earendil-works/pi-ai/providers/zai.models";

export const DEFAULT_WINDOW = 128_000;

/** 同名模型以原厂为准，聚合的 qwen-token-plan 放最后 */
const CATALOGS = [OPENAI_MODELS, ANTHROPIC_MODELS, GOOGLE_MODELS, DEEPSEEK_MODELS, XAI_MODELS, MOONSHOTAI_MODELS, ZAI_MODELS, MINIMAX_MODELS, QWEN_TOKEN_PLAN_MODELS] as
  unknown as Record<string, { contextWindow: number; maxTokens: number }>[];

export function contextWindowFor(id: string, env: NodeJS.ProcessEnv = process.env): number {
  const given = Number(env.KOMO_CONTEXT_WINDOW);
  if (given > 0) return given;
  const name = id.slice(id.lastIndexOf("/") + 1).toLowerCase();
  for (const key of [name, name.replace(/-\d{4,8}$/, "")]) {
    for (const catalog of CATALOGS) {
      if (!Object.hasOwn(catalog, key)) continue;
      const { contextWindow, maxTokens } = catalog[key];
      // GPT-5 系列标的 400k 是输入加输出的总数，输入单独封顶 272k，超了直接报错
      return /^gpt-5/.test(key) && contextWindow === 400_000 ? contextWindow - maxTokens : contextWindow;
    }
  }
  return DEFAULT_WINDOW;
}
