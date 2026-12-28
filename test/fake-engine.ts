import { EventHub, TurnTable, type LiveTurn } from "../src/engines/adapter-kit.js";
import type { ProviderInstance, SendTurnInput } from "../src/engines/contract.js";
import { driverOf, type EngineId } from "../src/shared/engine-id.js";

/** 测试用的引擎：script 拿到这一轮的输入和 LiveTurn，返回的字符串当作回复流出去 */
export type Script = (input: SendTurnInput, turn: LiveTurn) => Promise<string | void>;

export function fakeEngine(id: EngineId, script: Script, o: { steer?: boolean } = {}) {
  const hub = new EventHub(id);
  const table = new TurnTable(hub);
  const inputs: SendTurnInput[] = [];
  const instance: ProviderInstance & { inputs: SendTurnInput[] } = {
    instanceId: id, driverKind: driverOf(id)!, displayName: id, inputs,
    adapter: {
      provider: id,
      capabilities: { agentsMcp: true, nativeSessions: false },
      async sendTurn(input) {
        inputs.push(input);
        return table.start(input.threadId, async (turn) => {
          turn.emit({ type: "turn.started" });
          const reply = await script(input, turn);
          if (reply) turn.emit({ type: "content.delta", streamKind: "assistant_text", delta: reply });
          turn.complete(turn.signal.aborted ? "interrupted" : "done", { input: 10, output: 1, cacheRead: 0 });
        });
      },
      interruptTurn: (threadId, turnId) => table.interrupt(threadId, turnId),
      respondToRequest: (threadId, requestId, decision) => table.respond(threadId, requestId, decision.behavior),
      ...(o.steer && { steer: (threadId: string, text: string) => table.steer(threadId, text) }),
      hasSession: (threadId) => table.has(threadId),
      stopAll: () => table.stopAll(),
      onEvent: (listener) => hub.on(listener),
    },
    dispose: () => table.stopAll(),
  };
  return instance;
}

export const replying = (reply = "已核对") => async () => reply;
