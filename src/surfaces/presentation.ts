import type { App } from "../runtime/app.js";
import { driverOf, DRIVERS } from "../shared/engine-id.js";
import { contextTokens, estimateMessages, estimateTokens } from "../harness/compact.js";
import { DEFAULT_WINDOW } from "../harness/model-window.js";
import { MODE_LABEL, MODES, RISK_LABEL } from "../tools/permission.js";
import { ruleLabel } from "../runtime/schedule.js";

/** 上下文分项，照 Claude Code 的 Context 面板：系统提示词、工具、记忆、消息，剩下的是空余；有真实用量时总数用真实的 */
export function contextBreakdown(app: App, session = app.session, listed = app.toolView(session).listed) {
  const v = session.view();
  const tokensOf = (source: (s: string) => boolean) => listed.filter((t) => source(t.source ?? "builtin"))
    .reduce((n, t) => n + estimateTokens(JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters })), 0);
  const overhead = {
    system: estimateTokens(app.systemFor(session)),
    tools: tokensOf((s) => !s.startsWith("mcp:")),
    mcp: tokensOf((s) => s.startsWith("mcp:")),
    memory: estimateTokens(app.hindsight?.lastRecall ?? ""),
  };
  const fixed = overhead.system + overhead.tools + overhead.mcp + overhead.memory;
  const real = v.answeredSinceCompaction && v.messages.some((m) => m.role === "assistant" && m.usage.input + m.usage.cacheRead > 0);
  const used = real ? Math.max(contextTokens(v), fixed) : estimateMessages(v.messages) + fixed;
  const engine = app.engineFor(session);
  return {
    limit: (app.brainOf(session) ?? app.brain)?.model.contextWindow || DEFAULT_WINDOW,
    compactAt: app.settingsOf(session).triggerTokens,
    used,
    parts: [
      { id: "messages", label: "消息", tokens: used - fixed },
      { id: "mcp", label: "MCP 工具", tokens: overhead.mcp },
      { id: "tools", label: "内置工具", tokens: overhead.tools },
      { id: "system", label: "系统提示词", tokens: overhead.system },
      { id: "memory", label: "记忆", tokens: overhead.memory },
    ],
    tools: listed.length,
    mcpTools: listed.filter((t) => t.source?.startsWith("mcp:")).length,
    compacted: !!v.compaction,
    /** 外部引擎自己管上下文，这里只能按 komo 送过去的估 */
    estimated: driverOf(engine) !== "pi" || !real,
    engine: driverOf(engine),
  };
}

export function snapshot(app: App, o: { traceBase?: string; traceUp?: boolean; skipHistory?: boolean } = {}, session = app.session) {
  const v = session.view();
  const engine = app.engineFor(session);
  const { available, listed } = app.toolView(session);
  return {
    engine,
    driver: driverOf(engine),
    engines: [...new Set([...DRIVERS, ...Object.keys(app.engines)])].map((id) => ({ id, driver: driverOf(id), label: app.labelOf(id), available: !!app.engines[id] })),
    model: app.brainOf(session)?.model.id ?? app.labelOf(engine),
    /** 这个会话选的模型、推理强度；空的跟着引擎默认 */
    engineChoice: app.choiceOf(engine, session),
    channel: app.channel,
    /** 这个会话的工作目录；文件面板、相对路径都从这里算 */
    root: app.workspaceOf(session),
    defaultWorkspace: app.defaultWorkspace ?? null,
    traceBase: o.traceBase ?? null,
    traceUp: o.traceUp ?? !!o.traceBase,
    /** Langfuse 里这个会话的 session id */
    traceSession: `${app.channel}:${session.id}`,
    context: contextBreakdown(app, session, listed),
    session: { id: session.id, messages: session.messageCount, compacted: !!v.compaction, context: contextTokens(v), contextLimit: app.settingsOf(session).triggerTokens },
    modes: MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })),
    riskLabels: RISK_LABEL,
    history: o.skipHistory ? [] : app.history(session),
    tasks: app.scheduler.list().map(({ secret: _, ...t }) => ({ ...t, repeat: ruleLabel(t) })),
    waits: app.scheduler.waits(),
    profile: app.profile,
    memory: app.hindsight?.items ?? [],
    hindsight: app.hindsight?.status ?? app.memoryService,
    memoryProvider: app.memoryProvider,
    managedMemory: app.channel === "desktop" && process.env.KOMO_HINDSIGHT !== "1",
    brief: app.brief?.view() ?? null,
    skills: { autoLearn: app.skills.autoLearn, list: app.skills.list() },
    sessionTools: {
      follow: session.mcpSelection === null, locked: app.hasPending(session),
      catalog: app.mcpCatalog(session), listed: listed.map((t) => t.name),
    },
    tools: available.map((t) => ({ name: t.name, source: t.source ?? "builtin", description: t.description })),
  };
}
