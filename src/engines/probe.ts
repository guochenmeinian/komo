/** 问接口有哪些模型，顺便验证 key。照 OpenMausBot 的 agent-endpoint-models.ts：不跟跳转，key 不会被带到别的地址 */
const MAX_BYTES = 4 * 1024 * 1024;

export type ProbeStyle = "openai" | "anthropic" | "google";

export function modelsUrl(baseUrl: string, style: ProbeStyle) {
  const base = baseUrl.replace(/\/+$/, "");
  return style === "anthropic" && !/\/v\d+$/.test(base) ? `${base}/v1/models?limit=1000` : `${base}/models`;
}

export async function probeModels({ baseUrl, apiKey }: { baseUrl: string; apiKey: string }, style: ProbeStyle = "openai"): Promise<string[]> {
  const headers: Record<string, string> = style === "google" ? { "x-goog-api-key": apiKey }
    : style === "anthropic" ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01", ...(new URL(baseUrl).hostname !== "api.anthropic.com" && { authorization: `Bearer ${apiKey}` }) }
    : { authorization: `Bearer ${apiKey}` };
  let response: Response;
  try {
    response = await fetch(modelsUrl(baseUrl, style), { headers, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new Error((error as Error).name === "TimeoutError" ? "接口 10 秒没有回应" : "连不上这个地址，检查地址和网络");
  }
  const { status } = response;
  if (!response.ok) void response.body?.cancel().catch(() => {});
  if (status === 401 || status === 403) throw new Error(`接口不认这个 API key（HTTP ${status}）`);
  if (status === 404) throw new Error("这个地址没有模型列表（HTTP 404）。检查地址，或者直接填写模型编号");
  if (status >= 300 && status < 400) throw new Error("接口要求跳转，请直接填写最终的地址");
  if (!response.ok) throw new Error(`接口返回 HTTP ${status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error("返回的内容太大，这个地址可能不是接口");
  let body: { data?: { id?: unknown }[]; models?: { name?: unknown }[] } | null;
  try { body = JSON.parse(text); } catch { throw new Error("返回的不是 JSON，这个地址可能是网页而不是接口"); }
  const ids = Array.isArray(body?.data) ? body.data.map((m) => m?.id)
    : Array.isArray(body?.models) ? body.models.map((m) => typeof m?.name === "string" ? m.name.replace(/^models\//, "") : undefined) : [];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length <= 160))].sort();
}
