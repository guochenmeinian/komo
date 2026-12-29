/** 在后台问引擎一句：不带任何工具，只要一段文字。每日简报和技能复盘用；没有配 API 的人走 Codex / Claude 自己的账号 */
import { randomUUID } from "node:crypto";
import type { EngineChoice, ProviderInstance } from "./contract.js";

const TIMEOUT_MS = 180_000;

export async function askEngine({ adapter }: ProviderInstance, o: { system: string; text: string; cwd: string; choice?: EngineChoice; timeoutMs?: number; signal?: AbortSignal }): Promise<string> {
  const threadId = `ask-${randomUUID()}`;
  let reply = "";
  let timer: NodeJS.Timeout | undefined;
  let off = () => {};
  let abort = () => {};
  o.signal?.throwIfAborted();
  try {
    const done = new Promise<void>((resolve, reject) => {
      abort = () => { void adapter.interruptTurn(threadId); reject(o.signal?.reason); };
      o.signal?.addEventListener("abort", abort, {once:true});
      timer = setTimeout(() => { void adapter.interruptTurn(threadId); reject(new Error("等太久了，这次没有结果")); }, o.timeoutMs ?? TIMEOUT_MS);
      off = adapter.onEvent((e) => {
        if (e.threadId !== threadId) return;
        if (e.type === "content.delta" && e.streamKind === "assistant_text") reply = (e.replace ? "" : reply) + e.delta;
        // 引擎升级后可能多出关不掉的工具：一动手就停，结果不要（简报里有邮件这类外来内容）
        else if (e.type === "item.started" && e.itemType === "tool") { void adapter.interruptTurn(threadId); reject(new Error(`后台整理不该用工具，已停下：${e.title}`)); }
        // 没给工具就不该有要批准的事；万一有，一律不放行
        else if (e.type === "request.opened") void adapter.respondToRequest(threadId, e.requestId!, { behavior: "deny" });
        else if (e.type === "turn.completed") e.ok ? resolve() : reject(new Error(e.error ?? "没有完成"));
      });
    });
    done.catch(() => {});
    await adapter.sendTurn({ threadId, text: o.text, system: o.system, ...o.choice, history: [], cwd: o.cwd, approvalMode: "ask", textOnly: true });
    await done;
    return reply;
  } finally {
    o.signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
    off();
  }
}

/** 模型回答里的那个 JSON 对象；外面裹了代码块或多说了一句也认 */
export function jsonIn(text: string): Record<string, unknown> {
  const i = text.indexOf("{"), j = text.lastIndexOf("}");
  if (i >= 0 && j > i) {
    try {
      const value: unknown = JSON.parse(text.slice(i, j + 1));
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch { /* 下面统一报错 */ }
  }
  throw new Error("模型没有按格式回答");
}
