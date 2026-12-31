import { randomUUID } from "node:crypto";
import { runTurn } from "../harness/loop.js";
import { PI_EFFORTS, type Brain } from "../harness/model.js";
import { riskOf } from "../tools/permission.js";
import type { ToolDef } from "../tools/tool.js";
import { agentsClient } from "../mcp/agents/client.js";
import { EventHub, TurnTable } from "./adapter-kit.js";
import type { EngineModel, ProviderDriver, ProviderInstance, SendTurnInput } from "./contract.js";
import { piHistory } from "./transcript.js";

export interface PiConfig {
  id?: string;
  label?: string;
  /** 这一轮用哪个模型；不给就用设置里的默认 */
  brainFor: (model?: string) => Brain;
  listModels?: () => Promise<EngineModel[]>;
  /** Pi 自己的工具，按这一轮的工作目录生成：文件工具、沙盒 bash、联网。komo 的工具从 SendTurnInput.agents 来 */
  tools: (input: SendTurnInput) => ToolDef[];
  maxSteps?: number;
}

/** komo 自己的循环：工具在进程里跑，每次有风险的调用先发 request.opened；插话在两次模型调用之间进入上下文 */
export const piDriver: ProviderDriver<PiConfig> = {
  driverKind: "pi",
  metadata: { displayName: "Pi" },
  create({ id = "pi", label = "Pi", brainFor, listModels, tools, maxSteps }): ProviderInstance {
    const hub = new EventHub(id);
    const table = new TurnTable(hub);
    return {
      instanceId: id, driverKind: "pi", displayName: label,
      adapter: {
        provider: id,
        capabilities: { agentsMcp: true, nativeSessions: false },
        async sendTurn(input) {
          return table.start(input.threadId, async (turn) => {
            const steers: string[] = [];
            let open = true;
            turn.steer = async (text) => {
              if (!open) return "refused";
              steers.push(text);
              return "steered";
            };
            const agents = input.agents ? await agentsClient(input.agents).tools(turn.signal) : [];
            const native = input.textOnly ? [] : tools(input);
            let prompted = false;
            const names = new Map<string, string>();
            const r = await runTurn({
              brain: brainFor(input.model), system: input.system, history: piHistory(input.history), user: input.text, modelText:input.modelText, images: input.images, context: input.context,
              tools: [...native, ...agents], maxSteps, effort: input.effort, sessionId: input.traceSession, metadata: input.metadata, tags: input.tags,
              signal: turn.signal,
              permit: async (tool, args, itemId) => {
                const risk = riskOf(tool, args);
                // agents 服务那一侧按 komo 的权限模式检查
                if (!native.includes(tool)) return { allowed: true, verdict: "not-needed", risk };
                const behavior = await turn.ask(randomUUID(), { itemId, tool: tool.name, input: args, risk });
                return { allowed: behavior === "allow", verdict: behavior === "allow" ? "approved" : "denied", risk };
              },
              steering: (final) => {
                const texts = steers.splice(0);
                if (final && !texts.length) open = false;
                return texts;
              },
              onMessage: (message) => {
                const raw = { source: "pi" as const, payload: message };
                if (message.role === "assistant") turn.emit({ type: "item.completed", itemType: "assistant_text", raw, text: message.content.flatMap((c) => c.type === "text" ? [c.text] : []).join("") });
                else if (message.role === "toolResult") turn.emit({ type: "item.completed", itemId: message.toolCallId, itemType: "tool", raw, ok: !message.isError, output: message.content.map((c) => c.type === "text" ? c.text : "").join("") });
                else if (!prompted) { prompted = true; turn.emit({ type: "turn.started", raw }); }
                else turn.emit({ type: "item.completed", itemType: "user_message", raw, text: typeof message.content === "string" ? message.content : "" });
              },
              onEvent: (e) => {
                if (e.type === "text") turn.emit({ type: "content.delta", streamKind: "assistant_text", delta: e.delta, ...(e.replace && { replace: true as const }) });
                else if (e.type === "thinking") turn.emit({ type: "content.delta", streamKind: "reasoning", delta: e.delta });
                else if (e.type === "tool_start" && names.set(e.id, e.name)) turn.emit({ type: "item.started", itemId: e.id, itemType: "tool", title: e.name, input: e.args });
                // agents 的工具在服务那一侧过了权限才算开始跑，由 App 发 tool_running
                else if (e.type === "tool_running" && native.some((t) => t.name === names.get(e.id))) turn.emit({ type: "item.updated", itemId: e.id, itemType: "tool", status: "running" });
              },
            });
            open = false;
            turn.complete(r.stop === "aborted" ? "interrupted" : r.stop, r.usage, { error: r.error, traceId: r.traceId });
          });
        },
        interruptTurn: (threadId, turnId) => table.interrupt(threadId, turnId),
        respondToRequest: (threadId, requestId, decision) => table.respond(threadId, requestId, decision.behavior),
        steer: (threadId, text) => table.steer(threadId, text),
        hasSession: (threadId) => table.has(threadId),
        stopAll: () => table.stopAll(),
        listModels: listModels ?? (async () => { const { id: model } = brainFor().model; return [{ id: model, label: model, isDefault: true, efforts: PI_EFFORTS }]; }),
        onEvent: (listener) => hub.on(listener),
      },
      dispose: () => table.stopAll(),
    };
  },
};
