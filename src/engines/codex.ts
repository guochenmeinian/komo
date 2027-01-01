import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AUTH_ENV, CODEX_KEY_ENV, codexEndpointArgs, endpointModels, type EndpointConfig } from "./instances.js";
import { inSpan, traceIdOf } from "../shared/trace.js";
import type { Span } from "@opentelemetry/api";
import { errorText, EventHub, TurnTable, type LiveTurn } from "./adapter-kit.js";
import type { PrepareInput, ProviderDriver, ProviderInstance, SendTurnInput } from "./contract.js";
import { deferred, spawnEngine, type Frame } from "./transport.js";
import { NativeItems, nativePrompt } from "./transcript.js";
import { codexHomeEnv, prepareCodexHome } from "./codex-home.js";
import { AGENTS_SERVER, AGENTS_TOOL_TIMEOUT_SECONDS, traceAttributes } from "./mount.js";
import type { AgentsMount } from "../mcp/agents/protocol.js";

const option = (d: unknown, value: string) => !Array.isArray(d) || d.includes(value);

function operation(item: Frame) {
  switch (item.type) {
    case "commandExecution": return { name: "command", args: { command: item.command, cwd: item.cwd }, output: item.aggregatedOutput };
    case "fileChange": return { name: "changes", args: { changes: item.changes }, output: item.changes };
    case "webSearch": return { name: "web_search", args: { query: item.query || item.action?.query || item.action?.url || "" }, output: item.action ?? item.query };
    case "mcpToolCall": return { name: item.server === AGENTS_SERVER ? `${AGENTS_SERVER}.${item.tool}` : "mcp", args: { server: item.server, tool: item.tool, arguments: item.arguments }, output: item.result?.content ?? item.error?.message ?? item.result ?? item.error };
  }
}

/** `-c key=value` 的值按 TOML 解析，JSON 的字符串和字符串数组正好也是合法的 TOML */
const toml = (value: string | string[]) => JSON.stringify(value);

/** Codex 0.156 从 mcp_servers.<name>.* 挂 stdio MCP；env_vars 只写变量名，token 不出现在进程参数里 */
export function codexAgentsArgs(mount: AgentsMount) {
  const prefix = `mcp_servers.${AGENTS_SERVER}`;
  return [
    "-c", `${prefix}.command=${toml(mount.command)}`,
    "-c", `${prefix}.args=${toml(mount.args)}`,
    "-c", `${prefix}.env_vars=${toml(Object.keys(mount.env))}`,
    "-c", `${prefix}.default_tools_approval_mode="approve"`,
    "-c", `${prefix}.tool_timeout_sec=${AGENTS_TOOL_TIMEOUT_SECONDS}`,
  ];
}

interface CodexConfig {
  id: string; label: string; command: string; model?: string;
  /** 默认实例：komo 的 CODEX_HOME，登录链接到 ~/.codex */
  home?: string;
  /** 另加的账号或接口：自己的 CODEX_HOME，和 ~/.codex 无关 */
  env?: Record<string, string>;
  endpoint?: EndpointConfig;
}
/** 长期记忆只用 komo 的（Hindsight）：Codex 自带的在 komo 里不读也不写，不改用户的 ~/.codex/config.toml */
const NO_MEMORY = ["-c", "features.memories=false"];
/** 后台问一句时关掉它所有的工具：命令、搜索、连接器、插件、用户自己配的 MCP */
const TEXT_ONLY_OFF = ["shell_tool", "unified_exec", "apps", "plugins", "view_image", "multi_agent", "goals", "image_generation", "sleep_tool", "code_mode", "code_mode_host",
  "browser_use", "browser_use_external", "computer_use", "in_app_browser", "hooks", "skill_search", "tool_suggest"];
/** mcp_servers={} 会和配置文件合并，清不掉，只能按名字一个个关 */
function textOnlyArgs(home?: string) {
  let config = "";
  try { config = readFileSync(join(home ?? process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml"), "utf8"); } catch { /* 没有配置就没有 MCP */ }
  const names = new Set([...config.matchAll(/^\s*\[\s*mcp_servers\s*\.\s*("[^"]+"|'[^']+'|[\w-]+)/gm)].map((m) => m[1]));
  return [...TEXT_ONLY_OFF.map((f) => `features.${f}=false`), 'web_search="disabled"', ...[...names].map((n) => `mcp_servers.${n}.enabled=false`)].flatMap((c) => ["-c", c]);
}
/** 空闲多久关掉常驻进程 */
const IDLE_MS = 10 * 60_000;

/**
 * 一个 `codex app-server` 进程。冷启动要拉起用户配置里的插件、MCP 和连接器，"hi" 一轮实测 11–26 秒，
 * 同一进程里的下一轮约 3 秒，所以进程跟着会话常驻，空闲 IDLE_MS 后关掉。请求编号属于进程，跨轮递增。
 */
class CodexProcess {
  private counter = 0;
  private readonly waits = new Map<number, (frame: Frame) => void>();
  private idle?: NodeJS.Timeout;
  private readonly wire: ReturnType<typeof spawnEngine>;
  /** 这一轮的消息处理；轮与轮之间为空，引擎发来的请求一律拒绝 */
  listener?: (message: Frame) => void;
  initialized = false;
  /** 进程里已经加载的原生线程 */
  thread?: string;
  /** 预热时新开、还没跑过一轮的线程：没有续接编号的第一轮直接用它 */
  private spare?: string;
  dead = false;
  readonly closed: Promise<Error>;

  constructor(readonly key: string, { command, home, env, endpoint }: CodexConfig, cwd: string, agents: AgentsMount | undefined, model: string | undefined, private readonly textOnly = false) {
    const ownHome = home && prepareCodexHome(home); // 先备好，下面要读里面的配置
    const hidden = ["OPENAI_API_KEY", CODEX_KEY_ENV, ...Object.keys(agents?.env ?? {})];
    this.wire = spawnEngine(command, [
      "app-server", "--listen", "stdio://", ...NO_MEMORY, "-c", `shell_environment_policy.exclude=${toml(hidden)}`, ...(textOnly ? textOnlyArgs(ownHome) : ["-c", 'web_search="live"']),
      ...(endpoint ? codexEndpointArgs(endpoint) : []),
      ...(model ? ["-c", `model=${toml(model)}`] : []),
      ...(agents ? codexAgentsArgs(agents) : []),
    ], cwd, env ? [] : AUTH_ENV.codex, (message) => {
      if (!message.method) {
        if (typeof message.id === "number") this.waits.get(message.id)?.(message);
        return;
      }
      if (this.listener) this.listener(message);
      else if (message.id !== undefined) this.wire.send({ id: message.id, error: { code: -32601, message: "No Komo turn is running" } });
    }, undefined, { ...agents?.env, ...env, ...(ownHome && codexHomeEnv(ownHome)) });
    this.closed = this.wire.closed.then((error) => { this.dead = true; return error; });
  }

  send(frame: Frame) { return this.wire.send(frame); }

  async request(method: string, params: Frame, timeoutMs = 30_000) {
    const id = ++this.counter;
    const response = deferred<Frame>();
    this.waits.set(id, response.resolve);
    const timer = setTimeout(() => response.resolve({ error: { message: `Codex ${method} timed out`, timeout: true } }), timeoutMs);
    try {
      if (!this.wire.send({ id, method, params })) throw new Error("Codex 连接已关闭");
      const reply = await Promise.race([response.promise, this.closed.then((error) => { throw error; })]);
      if (reply.error) throw Object.assign(new Error(reply.error.message ?? `Codex ${method} 失败`), { timeout: !!reply.error.timeout });
      return reply.result as Frame;
    } finally {
      clearTimeout(timer);
      this.waits.delete(id);
    }
  }

  /** 预热的空线程是带哪份系统提示词开的；对不上就不能拿来用 */
  private spareInstructions?: string;

  private opening: Promise<unknown> = Promise.resolve();

  /** 预热还没完就来了第一轮：排在它后面，不然同一个进程会被初始化两次（Codex 报 Already initialized） */
  open(...args: [cwd: string, cursor: string | undefined, model: string | undefined, instructions: string, o?: { prewarm?: boolean }]) {
    const result = this.opening.then(() => this.openNow(...args));
    this.opening = result.catch(() => {});
    return result;
  }

  private async openNow(cwd: string, cursor: string | undefined, model: string | undefined, instructions: string, o: { prewarm?: boolean } = {}) {
    if (!this.initialized) {
      await this.request("initialize", { clientInfo: { name: "komo", version: "0.0.1" } });
      this.send({ method: "initialized" });
      this.initialized = true;
    }
    if (cursor && this.thread === cursor) return { thread: cursor, resumed: true };
    if (!cursor && this.spare && !o.prewarm && this.spareInstructions === instructions) {
      const thread = this.spare;
      this.spare = undefined;
      return { thread, resumed: false };
    }
    // developerInstructions 让 Codex 知道自己在 komo 里：记忆、自动化、应用这些工具和规矩（OMB 同样这样传）
    const options = { cwd, approvalPolicy: this.textOnly ? "never" : "on-request", approvalsReviewer: "user", sandbox: this.textOnly ? "read-only" : "workspace-write", ...(this.textOnly && { ephemeral: true }), developerInstructions: instructions, ...(model && { model }) };
    const start = () => this.request("thread/start", options);
    let resumed = !!cursor;
    const { thread } = cursor ? await this.request("thread/resume", { ...options, threadId: cursor, excludeTurns: true }).catch((error: Error) => {
      // Only rebuild before turn/start. Never replay a submitted turn.
      if (!/no rollout found|thread not found|thread [a-z0-9-]+ already has an active writer/i.test(error.message)) throw error;
      resumed = false;
      return start();
    }) : await start();
    if (typeof thread?.id !== "string") throw new Error("Codex 没有返回线程编号");
    this.thread = thread.id;
    if (o.prewarm && !resumed) { this.spare = thread.id; this.spareInstructions = instructions; }
    return { thread: thread.id as string, resumed };
  }

  park(onIdle: () => void) {
    this.listener = undefined;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => { onIdle(); this.stop(); }, IDLE_MS);
    this.idle.unref();
  }

  unpark() { clearTimeout(this.idle); }

  stop() {
    clearTimeout(this.idle);
    this.listener = undefined;
    this.wire.stop();
  }
}

/** 网络问题的原文（workspace routing discovery failed）看不出该做什么 */
function explain(message?: string) {
  if (!message) return "Codex 未完成本轮";
  return /workspace routing discovery|stream disconnected|error sending request|connection (failed|refused|reset)/i.test(message)
    ? `Codex 连不上 OpenAI，请检查代理或网络，也可以先换一个 AI（${message}）` : message;
}

async function codexTurn(proc: CodexProcess, model: string | undefined, turn: LiveTurn, input: SendTurnInput, span?: Span) {
  const items = new NativeItems("codex", turn);
  const terminal = deferred<Frame>();
  const operations = new Map<string, NonNullable<ReturnType<typeof operation>>>();
  const usage = { input: 0, cacheRead: 0, output: 0 };
  let cursor = input.resumeCursor;
  let activeTurn: string | undefined;
  let prompting = false;
  const canRespond = new Set<string | number>();
  const abort = () => proc.stop();
  turn.signal.addEventListener("abort", abort, { once: true });

  proc.listener = (message) => {
    const p: Frame = message.params ?? {};
    if (message.id !== undefined) {
      const id = message.id as string | number;
      const commandApproval = message.method === "item/commandExecution/requestApproval";
      if (commandApproval || message.method === "item/fileChange/requestApproval") {
        if (p.threadId !== cursor || (activeTurn && p.turnId !== activeTurn) || typeof p.itemId !== "string") {
          proc.send({ id, result: { decision: "decline" } });
          return;
        }
        const name = commandApproval ? "command" : "changes";
        const args = { ...operations.get(p.itemId)?.args, ...p };
        canRespond.add(id);
        void items.approve(p.itemId, name, args, commandApproval ? "destructive" : "write").then((behavior) => {
          if (!canRespond.delete(id)) return;
          const decision = behavior === "allow" && option(p.availableDecisions, "accept") ? "accept" : "decline";
          proc.send({ id, result: { decision } });
        });
      } else if (message.method === "mcpServer/elicitation/request" && p.serverName === AGENTS_SERVER && p._meta?.codex_approval_kind === "mcp_tool_call") {
        // komo 自己的工具在 agents 服务里按 komo 的权限模式检查，这里不再问一次
        proc.send({ id, result: { action: "accept", content: {} } });
      } else if (message.method === "item/permissions/requestApproval") {
        proc.send({ id, result: { permissions: {}, scope: "turn" } });
      } else {
        proc.send({ id, error: { code: -32601, message: "Request unsupported in Komo" } });
      }
      return;
    }
    if (!prompting || p.threadId !== cursor) return;
    if (activeTurn && p.turnId && p.turnId !== activeTurn) return;
    switch (message.method) {
      case "item/agentMessage/delta":
        if (typeof p.delta === "string" && typeof p.itemId === "string") items.delta(p.itemId, p.delta);
        break;
      case "item/reasoning/summaryTextDelta":
        if (typeof p.delta === "string" && p.delta) turn.emit({ type: "content.delta", streamKind: "reasoning", delta: p.delta });
        break;
      case "item/started":
      case "item/completed": {
        const item: Frame = p.item ?? {};
        if (typeof item.id !== "string") break;
        if (item.type === "agentMessage") {
          if (typeof item.text === "string") items.text(item.id, item.text);
          break;
        }
        const op = operation(item);
        if (!op) break;
        operations.set(item.id, op);
        items.start(item.id, op.name, op.args); // 要审批的，随后的审批请求会把状态改掉
        // webSearch 完成时没有 status 字段（Codex 0.156）：只把 failed、declined 和非零退出码算失败
        if (message.method === "item/completed") items.end(item.id, item.status !== "failed" && item.status !== "declined" && (item.exitCode == null || item.exitCode === 0), op.output);
        break;
      }
      case "serverRequest/resolved":
        canRespond.delete(p.requestId);
        break;
      case "thread/tokenUsage/updated": {
        const last = p.tokenUsage?.last ?? {};
        usage.cacheRead = Number(last.cachedInputTokens) || 0;
        usage.input = Math.max(0, (Number(last.inputTokens) || 0) - usage.cacheRead);
        usage.output = Number(last.outputTokens) || 0;
        break;
      }
      case "turn/started":
        activeTurn = typeof p.turn?.id === "string" ? p.turn.id : activeTurn;
        break;
      case "error":
        // Codex 连不上时自己重试十次，前后两三分钟；不说出来就像卡死
        if (p.willRetry) turn.emit({ type: "runtime.retry", message: `连不上 OpenAI，正在重试 ${/\d+\/\d+/.exec(String(p.error?.message ?? ""))?.[0] ?? ""}`.trim() });
        break;
      case "turn/completed":
        if (!activeTurn || p.turn?.id === activeTurn) terminal.resolve(p.turn ?? {});
        break;
    }
  };

  turn.steer = async (text) => {
    if (!prompting || !cursor || !activeTurn || turn.signal.aborted) return "refused";
    try {
      await proc.request("turn/steer", { threadId: cursor, input: [{ type: "text", text, text_elements: [] }], expectedTurnId: activeTurn }, 10_000);
      turn.emit({ type: "item.completed", itemType: "user_message", text });
      return "steered";
    } catch (error) {
      return (error as { timeout?: boolean }).timeout ? "indeterminate" : "refused";
    }
  };

  const finish = (stop: "done" | "error" | "interrupted", error?: string) => {
    items.close(error);
    return { stop, error, usage, toolCount: items.toolCount };
  };

  try {
    turn.signal.throwIfAborted();
    const opened = await proc.open(input.cwd, cursor, model, input.system);
    if (opened.thread !== input.resumeCursor) turn.emit({ type: "session.started", sessionId: opened.thread, ...(input.resumeCursor && { rebuilt: true }) });
    cursor = opened.thread;
    prompting = true;
    const prompt = nativePrompt(input, opened.resumed);
    const rebuilt = !!input.resumeCursor && !opened.resumed;
    span?.setAttributes({
      "langfuse.observation.input": prompt, "langfuse.trace.metadata.codex_thread": opened.thread,
      "langfuse.trace.metadata.codex_resumed": opened.resumed,
      ...(rebuilt && { "langfuse.trace.tags": [...input.tags ?? [], "codex-rebuilt"], "langfuse.trace.metadata.codex_previous_thread": input.resumeCursor }),
    });
    const { turn: started } = await proc.request("turn/start", {
      threadId: cursor, cwd: input.cwd, input: [{ type: "text", text: prompt, text_elements: [] }, ...(input.images ?? []).map(({ path }) => ({ type: "localImage", path }))],
      approvalPolicy: input.textOnly ? "never" : "on-request", approvalsReviewer: "user", ...(model && { model }),
      summary: "concise", ...(input.effort && { effort: input.effort }),
      ...(input.fast !== undefined && { serviceTierForTurn: input.fast ? "priority" : "default" }),
      sandboxPolicy: input.textOnly ? { type: "readOnly" } : { type: "workspaceWrite", writableRoots: [input.cwd], networkAccess: false },
    });
    activeTurn = started?.id ?? activeTurn;
    const done = await Promise.race([terminal.promise, proc.closed.then((error) => { throw error; })]);
    if (done.status === "completed") return finish("done");
    if (done.status === "interrupted") return finish("interrupted");
    return finish("error", explain(done.error?.message));
  } catch (error) {
    return turn.signal.aborted ? finish("interrupted") : finish("error", errorText(error));
  } finally {
    turn.signal.removeEventListener("abort", abort);
    turn.steer = undefined;
    canRespond.clear();
    proc.listener = undefined;
  }
}

/** 进程按会话常驻：目录、模型、挂载都没变就接着用，线程已经加载就直接开新一轮 */
export const codexDriver: ProviderDriver<CodexConfig> = {
  driverKind: "codex",
  metadata: { displayName: "Codex" },
  create(config): ProviderInstance {
    const { id, label, model, endpoint } = config;
    const hub = new EventHub(id);
    const table = new TurnTable(hub);
    const warm = new Map<string, CodexProcess>();
    const keyOf = (input: PrepareInput) => JSON.stringify([input.cwd, input.agents?.token ?? null, input.agents?.args ?? null]);
    const take = (input: PrepareInput, textOnly = false) => {
      const key = keyOf(input);
      const kept = warm.get(input.threadId);
      warm.delete(input.threadId);
      if (kept && !kept.dead && kept.key === key) { kept.unpark(); return kept; }
      kept?.stop();
      return new CodexProcess(key, config, input.cwd, input.agents, model, textOnly);
    };
    const keep = (threadId: string, proc: CodexProcess) => {
      if (proc.dead) return;
      warm.get(threadId)?.stop();
      warm.set(threadId, proc);
      proc.park(() => { if (warm.get(threadId) === proc) warm.delete(threadId); });
    };
    const stopAll = async () => {
      for (const proc of warm.values()) proc.stop();
      warm.clear();
      await table.stopAll();
    };
    return {
      instanceId: id, driverKind: "codex", displayName: label,
      adapter: {
        provider: id,
        capabilities: { agentsMcp: true, nativeSessions: true },
        async listModels() {
          if (endpoint) return endpointModels(endpoint).map((m) => ({ id: m, label: m, isDefault: m === endpoint.model, ...(/(^|\/)(gpt-5|o\d)/.test(m) && { efforts: ["low", "medium", "high"] }) }));
          const proc = new CodexProcess("models", config, homedir(), undefined, undefined);
          try {
            await proc.request("initialize", { clientInfo: { name: "komo", version: "0.0.1" } }, 5_000);
            proc.send({ method: "initialized" });
            const { data } = await proc.request("model/list", { limit: 100 }, 20_000).catch((error: Error & { timeout?: boolean }) => {
              throw error.timeout ? new Error("读不到 Codex 的模型列表，请检查代理或网络") : error; // 断网时它约 5 秒后才给缓存的那份
            });
            return (Array.isArray(data) ? data : []).filter((m: Frame) => !m.hidden)
              .map((m: Frame) => ({
                id: String(m.model ?? m.id), label: String(m.displayName ?? m.model), description: m.description, isDefault: !!m.isDefault,
                efforts: (m.supportedReasoningEfforts ?? []).map((e: Frame) => String(e.reasoningEffort ?? e)), defaultEffort: m.defaultReasoningEffort,
                fastTier: (m.serviceTiers ?? []).some((t: Frame) => t.id === "priority"), fastByDefault: m.defaultServiceTier === "priority",
              }));
          } finally {
            proc.stop();
          }
        },
        async sendTurn(input) {
          return table.start(input.threadId, (turn) => inSpan("turn", traceAttributes(id, input), async (span) => {
            turn.emit({ type: "turn.started" });
            const proc = take(input, input.textOnly);
            const result = await codexTurn(proc, input.model || model, turn, input, span);
            if (result.stop === "done" && !input.textOnly) keep(input.threadId, proc);
            else proc.stop();
            span.setAttribute("langfuse.observation.output", result.error ?? "");
            turn.complete(result.stop, result.usage, { error: result.error, traceId: traceIdOf(span) });
          }));
        },
        async prepare(input) {
          if (table.has(input.threadId) || warm.has(input.threadId)) return;
          const proc = take(input);
          keep(input.threadId, proc);
          try {
            await proc.open(input.cwd, input.resumeCursor, input.model || model, input.system, { prewarm: true });
          } catch {
            proc.stop();
          }
        },
        interruptTurn: (threadId, turnId) => table.interrupt(threadId, turnId),
        respondToRequest: (threadId, requestId, decision) => table.respond(threadId, requestId, decision.behavior),
        steer: (threadId, text) => table.steer(threadId, text),
        hasSession: (threadId) => table.has(threadId),
        stopAll,
        onEvent: (listener) => hub.on(listener),
      },
      dispose: stopAll,
    };
  },
};
