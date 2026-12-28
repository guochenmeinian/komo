import type { EngineId } from "../shared/engine-id.js";
import type { SendTurnInput } from "./contract.js";

/** 每个引擎里 komo 工具服务的名字：Codex 里是 komo.<tool>，Claude 里是 mcp__komo__<tool> */
export const AGENTS_SERVER = "komo";
/** 工具可能在等人批准，超时要比引擎默认的 60 秒长得多 */
export const AGENTS_TOOL_TIMEOUT_SECONDS = 960;

export const traceAttributes = (engine: EngineId, input: SendTurnInput) => ({
  "langfuse.observation.type": "agent",
  "langfuse.session.id": input.traceSession,
  "langfuse.trace.metadata.engine": engine,
  ...Object.fromEntries(Object.entries(input.metadata ?? {}).map(([key, value]) => [`langfuse.trace.metadata.${key}`, value])),
  "langfuse.trace.input": input.text,
  ...(input.tags?.length ? { "langfuse.trace.tags": input.tags } : {}),
});
