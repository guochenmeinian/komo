import type { ProviderAdapter, RuntimeEvent } from "../engines/contract.js";
import { deferred } from "../engines/transport.js";
import type { DriverKind } from "../shared/engine-id.js";
import type { AppEvent } from "./events.js";
import { TurnFold } from "./fold.js";

type Completed = Extract<RuntimeEvent, { type: "turn.completed" }>;
type Hooks = {
  current(): boolean;
  emit(event: AppEvent): void;
  input(): void;
  approve(event: Extract<RuntimeEvent,{type:"request.opened"}>): void;
  started(id: string): void;
  settled(): Promise<void>;
};

// One subscription per turn. Some adapters emit synchronously inside sendTurn.
export class TurnOrchestrator {
  async run(adapter: ProviderAdapter, driver: DriverKind, input: Parameters<ProviderAdapter["sendTurn"]>[0],
    signal: AbortSignal, hooks: Hooks) {
    const fold = new TurnFold(driver, input.text);
    const completed = deferred<Completed>();
    const names = new Map<string, { name: string; args: unknown; started:number }>();
    const calls: {name:string; ms:number; ok:boolean}[]=[];
    let engineTurn: string | undefined;
    let cursor: string | undefined;
    const unsubscribe = adapter.onEvent((e) => {
      if (e.threadId !== input.threadId || (engineTurn && e.turnId && e.turnId !== engineTurn) || !hooks.current()) return;
      fold.add(e);
      switch (e.type) {
        case "session.started": if (e.sessionId) cursor = e.sessionId; break;
        case "content.delta": hooks.emit(e.streamKind === "reasoning" ? { type: "thinking", delta: e.delta } : { type: "text", delta: e.delta, ...(e.replace && { replace: true as const }) }); break;
        case "item.started":
          names.set(e.itemId!, { name: e.title, args: e.input, started:performance.now() });
          hooks.emit({ type: "tool_start", id: e.itemId!, name: e.title, args: e.input });
          break;
        case "item.updated": hooks.emit({ type: "tool_running", id: e.itemId! }); break;
        case "item.completed":
          if (e.itemType === "tool") {
            const tool = names.get(e.itemId!);
            if (tool) {
              const name=tool.name.replace(/^komo_native__\w+?__/,"");
              const args=tool.args as {action?:unknown; arguments?:{action?:unknown}} | undefined;
              const action=args?.arguments?.action ?? args?.action;
              const suffix=/(document_read|arrangement)$/.test(name) && typeof action==="string" && /^[a-z_]{1,30}$/.test(action) ? "."+action : "";
              calls.push({name:name+suffix,ms:Math.round(performance.now()-tool.started),ok:e.ok});
            }
            hooks.emit({ type: "tool_end", id: e.itemId!, name: tool?.name ?? "tool", args: tool?.args, ok: e.ok, output: e.output });
          } else if (e.itemType === "user_message") {
            hooks.input();
            hooks.emit({ type: "input", text: e.text, merged: 1 });
          }
          break;
        case "request.opened": hooks.approve(e); break;
        case "runtime.retry": hooks.emit({ type: "status", label: e.message }); break;
        case "turn.completed": completed.resolve(e); break;
      }
    });
    const interrupt = () => { if (engineTurn) void adapter.interruptTurn(input.threadId,engineTurn); };
    try {
      engineTurn = (await adapter.sendTurn(input)).turnId;
      hooks.started(engineTurn);
      if (signal.aborted) interrupt();
      else signal.addEventListener("abort",interrupt,{once:true});
      const done = await completed.promise;
      await hooks.settled();
      const stop = done.stopReason === "interrupted" ? "aborted" : done.stopReason;
      return {done,stop,fold,cursor,calls,messages:fold.messages()};
    } finally {
      signal.removeEventListener("abort",interrupt);
      unsubscribe();
    }
  }
}
