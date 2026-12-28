/**
 * 追踪：OpenTelemetry span 用 OTLP 发到 Langfuse 的 /api/public/otel。
 * 一轮对话一条 trace（turn），里面每次模型调用一个 generation，每次工具调用一个 tool。
 * Langfuse 按 langfuse.* 属性识别 trace 和观测的类型、输入输出、用量；没配 Langfuse 时 OTel 全是空操作。
 */
import { context, trace, SpanStatusCode, type Attributes, type Span } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";

let provider: NodeTracerProvider | null = null;

/** processor 给测试用（内存导出器）；不给就按 LANGFUSE_HOST / LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY 发到 Langfuse */
export function initTracing(env: NodeJS.ProcessEnv = process.env, processor?: SpanProcessor): boolean {
  const host = env.LANGFUSE_HOST, pk = env.LANGFUSE_PUBLIC_KEY, sk = env.LANGFUSE_SECRET_KEY;
  if (!processor && !(host && pk && sk)) return false;
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ "service.name": "komo-core" }),
    spanProcessors: [processor ?? new BatchSpanProcessor(new OTLPTraceExporter({
      url: `${host!.replace(/\/$/, "")}/api/public/otel/v1/traces`,
      headers: { Authorization: `Basic ${Buffer.from(`${pk}:${sk}`).toString("base64")}` },
    }), { scheduledDelayMillis: 1000 })],
  });
  provider.register();
  return true;
}

export async function shutdownTracing(): Promise<void> {
  await provider?.shutdown();
  provider = null;
  trace.disable();
}

/** 对象转成 JSON 字符串属性，太长截断 */
export const json = (v: unknown, max = 20_000) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** 去掉 undefined，对象值转 JSON：OTel 属性只收基本类型 */
export function attrs(a: Record<string, unknown>): Attributes {
  const out: Attributes = {};
  for (const [k, v] of Object.entries(a)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "object" && !Array.isArray(v) ? json(v) : (v as never);
  }
  return out;
}

const tracer = () => trace.getTracer("komo-core");

/** 在一个新 span 里跑 fn；fn 里再开的 span 都挂在它下面。出错记成 ERROR 再抛 */
export async function inSpan<T>(name: string, a: Record<string, unknown>, fn: (span: Span) => Promise<T>): Promise<T> {
  return tracer().startActiveSpan(name, { attributes: attrs(a) }, context.active(), async (span) => {
    try {
      return await fn(span);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      span.setStatus({ code: SpanStatusCode.ERROR, message: msg });
      span.setAttributes(attrs({ "langfuse.observation.level": "ERROR", "langfuse.observation.status_message": msg.slice(0, 500) }));
      throw e;
    } finally {
      span.end();
    }
  });
}

export const traceIdOf = (span: Span) => span.spanContext().traceId;
