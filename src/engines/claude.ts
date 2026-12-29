import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTH_ENV, endpointModels, type EndpointConfig } from "./instances.js";
import { inSpan, traceIdOf } from "../shared/trace.js";
import { errorText, EventHub, TurnTable, type LiveTurn } from "./adapter-kit.js";
import type { ProviderDriver, ProviderInstance, SendTurnInput } from "./contract.js";
import { AGENTS_SERVER, AGENTS_TOOL_TIMEOUT_SECONDS, traceAttributes } from "./mount.js";
import { deferred, spawnEngine, type Frame } from "./transport.js";
import { NativeItems, nativePrompt } from "./transcript.js";
import type { AgentsMount } from "../mcp/agents/protocol.js";

const AGENTS_PREFIX = `mcp__${AGENTS_SERVER}__`;

/** --mcp-config 写成只有自己能读的文件：token 不出现在进程参数里 */
function mcpConfigFile(mount: AgentsMount) {
  const file = join(tmpdir(), `komo-mcp-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify({ mcpServers: { [AGENTS_SERVER]: { type: "stdio", command: mount.command, args: mount.args, env: mount.env } } }), { mode: 0o600 });
  return file;
}

interface ClaudeConfig { id: string; label: string; command: string; env?: Record<string, string>; endpoint?: EndpointConfig }
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

async function claudeTurn({ command, env }: ClaudeConfig, turn: LiveTurn, input: SendTurnInput) {
  const items = new NativeItems("claude", turn);
  const terminal = deferred<Frame>();
  const usage = { input: 0, cacheRead: 0, output: 0 };
  // 长期记忆只用 komo 的（Hindsight），关掉 Claude Code 自带的
  const settings = { autoMemoryEnabled: false, sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false } };
  const mcpFile = input.agents ? mcpConfigFile(input.agents) : undefined;
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--replay-user-messages",
    "--permission-mode", "manual", "--permission-prompt-tool", "stdio", "--restricted", "--strict-mcp-config", "--mcp-config", mcpFile ?? '{"mcpServers":{}}',
    "--tools", input.textOnly ? "" : "Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch", ...(input.textOnly ? ["--no-session-persistence"] : []), "--settings", JSON.stringify(settings),
    "--append-system-prompt", input.system,
    ...(input.model ? ["--model", input.model] : []),
    ...(input.effort ? ["--effort", input.effort] : []),
    ...(input.resumeCursor ? ["--resume", input.resumeCursor] : []),
  ];
  let cursor = input.resumeCursor;
  let messageId = "";
  /** 写进 stdin 还没被引擎收下的插话；有它们在，result 之后还有一段续跑 */
  const steers = new Map<string, string>();
  const wire = spawnEngine(command, args, input.cwd,
    [...(env ? [] : AUTH_ENV.claude), "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"], (p) => {
    if (p.parent_tool_use_id) return;
    if (p.type === "system" && p.subtype === "init" && typeof p.session_id === "string" && p.session_id !== cursor) {
      turn.emit({ type: "session.started", sessionId: p.session_id });
      cursor = p.session_id;
    }
    if (p.type === "control_request") {
      const req: Frame = p.request ?? {};
      const respond = (response: Frame) => wire.send({ type: "control_response", response: {
        subtype: "success", request_id: p.request_id, response,
      } });
      if (req.subtype === "can_use_tool" && typeof req.tool_name === "string" && typeof req.tool_use_id === "string") {
        const payload = req.input && typeof req.input === "object" ? req.input : {};
        if (req.tool_name.startsWith(AGENTS_PREFIX)) {
          // komo 自己的工具在 agents 服务里按 komo 的权限模式检查，这里不再问一次
          respond({ behavior: "allow", updatedInput: payload });
          return;
        }
        if (req.tool_name === "Bash" && payload.dangerouslyDisableSandbox) {
          respond({ behavior: "deny", message: "Komo requires sandboxed shell commands" });
          return;
        }
        const web = req.tool_name === "WebSearch" || req.tool_name === "WebFetch";
        const risk = web ? "read" : ["Edit", "Write"].includes(req.tool_name) ? "write" : "destructive";
        void items.approve(req.tool_use_id, req.tool_name, payload, risk, !web).then((behavior) => {
          if (behavior === "deny" || turn.signal.aborted) respond({ behavior: "deny", message: "The user declined this operation" });
          else respond({ behavior: "allow", updatedInput: payload });
        });
      } else {
        wire.send({ type: "control_response", response: { subtype: "error", request_id: p.request_id, error: "Request unsupported in Komo" } });
      }
      return;
    }

    if (p.type === "stream_event") {
      const event: Frame = p.event ?? {};
      if (event.type === "message_start") messageId = event.message?.id ?? "";
      if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && typeof event.delta.text === "string") {
        items.delta(`${messageId}:${event.index}`, event.delta.text);
      }
    } else if (p.type === "assistant" && Array.isArray(p.message?.content)) {
      p.message.content.forEach((block: Frame, index: number) => {
        if (block.type === "text" && typeof block.text === "string") items.text(`${p.message.id ?? messageId}:${index}`, block.text);
        if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") items.start(block.id, block.name, block.input ?? {}, false);
      });
    } else if (p.type === "user") {
      const steered = typeof p.uuid === "string" ? steers.get(p.uuid) : undefined;
      if (steered !== undefined) {
        steers.delete(p.uuid);
        turn.emit({ type: "item.completed", itemType: "user_message", text: steered });
      }
      if (Array.isArray(p.message?.content)) {
        for (const block of p.message.content) if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
          items.end(block.tool_use_id, !block.is_error, block.content);
        }
      }
    } else if (p.type === "result") {
      if (typeof p.session_id === "string") cursor = p.session_id;
      usage.input += Number(p.usage?.input_tokens) || 0;
      usage.cacheRead += Number(p.usage?.cache_read_input_tokens) || 0;
      usage.output += Number(p.usage?.output_tokens) || 0;
      // Claude Code 2.1.282 起 result 带 queued_turn_count：插话还在排队时，后面还有一段续跑
      if (!steers.size && !(Number(p.queued_turn_count) > 0)) terminal.resolve(p);
    }
  }, turn.signal, { ...env, MCP_TOOL_TIMEOUT: String(AGENTS_TOOL_TIMEOUT_SECONDS * 1000) });

  const user = (text: string, uuid: string, images: typeof input.images = []) =>
    wire.send({ type: "user", uuid, message: { role: "user", content: [{ type: "text", text }, ...images.map(({ data }) => ({ type: "image", source: { type: "base64", media_type: "image/png", data } }))] }, parent_tool_use_id: null, session_id: "" });

  turn.steer = async (text) => {
    if (turn.signal.aborted) return "refused";
    const uuid = randomUUID();
    steers.set(uuid, text);
    if (user(text, uuid)) return "steered";
    steers.delete(uuid);
    return "refused";
  };

  const finish = (stop: "done" | "error" | "interrupted", error?: string) => {
    items.close(error);
    return { stop, error, usage };
  };

  try {
    user(nativePrompt(input, !!input.resumeCursor), randomUUID(), input.images);
    const result = await Promise.race([terminal.promise, wire.closed.then((error) => { throw error; })]);
    if (result.is_error || result.subtype !== "success") {
      const error = result.errors?.filter?.((e: unknown) => typeof e === "string").join("\n") || result.result || "Claude Code 未完成本轮";
      return finish("error", error);
    }
    if (typeof result.result === "string") items.fallback(result.result);
    return finish("done");
  } catch (error) {
    return turn.signal.aborted ? finish("interrupted") : finish("error", errorText(error));
  } finally {
    turn.steer = undefined;
    wire.stop();
    if (mcpFile) rmSync(mcpFile, { force: true });
  }
}

/** 一轮一个 claude -p 进程：会话编号是续接编号 */
export const claudeDriver: ProviderDriver<ClaudeConfig> = {
  driverKind: "claude",
  metadata: { displayName: "Claude Code" },
  create(config): ProviderInstance {
    const { id, label, endpoint } = config;
    const hub = new EventHub(id);
    const table = new TurnTable(hub);
    return {
      instanceId: id, driverKind: "claude", displayName: label,
      adapter: {
        provider: id,
        capabilities: { agentsMcp: true, nativeSessions: true },
        // Claude Code 的 --model 认这几个别名，跟着账号走到当时最新的版本
        // 接到别的地址时别名不一定有，用接口自己的模型
        listModels: async () => endpoint
          ? endpointModels(endpoint).map((m) => ({ id: m, label: m, isDefault: m === endpoint.model, ...(/^claude-(opus|sonnet)/.test(m) && { efforts: EFFORTS }) }))
          : [
            { id: "opus", label: "Opus", description: "最强，适合难题和长任务", efforts: EFFORTS },
            { id: "sonnet", label: "Sonnet", description: "日常任务，快而稳", efforts: EFFORTS },
            { id: "haiku", label: "Haiku", description: "最快、最便宜" },
          ],
        async sendTurn(input) {
          return table.start(input.threadId, (turn) => inSpan("turn", traceAttributes(id, input), async (span) => {
            turn.emit({ type: "turn.started" });
            const result = await claudeTurn(config, turn, input);
            turn.complete(result.stop, result.usage, { error: result.error, traceId: traceIdOf(span) });
          }));
        },
        interruptTurn: (threadId, turnId) => table.interrupt(threadId, turnId),
        respondToRequest: (threadId, requestId, decision) => table.respond(threadId, requestId, decision.behavior),
        steer: (threadId, text) => table.steer(threadId, text),
        hasSession: (threadId) => table.has(threadId),
        stopAll: () => table.stopAll(),
        onEvent: (listener) => hub.on(listener),
      },
      dispose: () => table.stopAll(),
    };
  },
};
