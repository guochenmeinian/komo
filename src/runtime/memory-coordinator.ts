import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { Message } from "@earendil-works/pi-ai";
import { askEngine } from "../engines/ask.js";
import { askBrain } from "../harness/model.js";
import { stripContext, userTextsOf } from "../harness/context.js";
import { memoryQueueFile, PendingMemories } from "./hindsight.js";
import type { App } from "./app.js";
import type { EngineRegistry } from "./engine-registry.js";
import { questionOf, recallQuery, codexMemoryModel, rewriteTimeoutMs } from "./turn-memory.js";

/** 只挡住密钥和密码，不按内容筛 */
const secret = /(?:\b(?:password|api[_ -]?key|access[_ -]?token|bearer|secret)\b|密码|验证码|密钥|sk-[\w-]{10,}|gh[pousr]_[\w-]{10,}|-----BEGIN .*PRIVATE KEY)/i;

/** 这一轮用户说的原话，去掉界面加的上下文、附件和选区；附上一条回答的开头，好让 Hindsight 看懂指代 */
export function said(texts: string[], history: Message[]) {
  const text = texts.map(x => questionOf(stripContext(x))).filter(Boolean).join("\n").slice(0, 3000);
  if (!text || secret.test(text)) return;
  const last = history.at(-1);
  const previous = last?.role === "assistant" && last.stopReason === "stop" ? last.content.flatMap(c => c.type === "text" ? [c.text] : []).join("\n").trim().slice(0, 1500) : "";
  return { text, ...(previous && !secret.test(previous) && { previous }) };
}

export class MemoryCoordinator {
  private readonly pending: PendingMemories;
  constructor(private state: Pick<App,"memoryBank"|"hindsight"|"memoryService"|"memoryProvider"|"extract"|"dataDir">,
    private registry: EngineRegistry, private changed: () => void) {
    this.pending = new PendingMemories(memoryQueueFile(state.dataDir,state.memoryBank));
  }
  get enabled() { return this.state.extract && !!(this.state.hindsight || this.state.memoryService); }

  async recall(question: string, history: Message[], signal: AbortSignal) {
    const service = this.state.hindsight;
    if (!service?.available || !this.enabled || !question) return;
    const query = await recallQuery(question, history, this.generate.bind(this), signal);
    if (!signal.aborted && service === this.state.hindsight) return service.recall(query,signal);
  }
  capture(id: string, sessionId: string, user: string, messages: Message[], history: Message[]) {
    if (!this.enabled) return;
    const input = said([user, ...userTextsOf(messages.slice(1))], history);
    if (input) this.pending.add({ id, at: Date.now(), sessionId, ...input });
    this.flush();
  }
  flush() {
    if (this.enabled) void this.state.hindsight?.flush(this.pending, this.changed);
  }
  private async generate(system: string, text: string, signal: AbortSignal) {
    if (this.state.memoryProvider === "api") {
      const brain = this.registry.brainFor("pi");
      if (!brain) throw Error("记忆接口未配置");
      return askBrain(brain, system, text, signal);
    }
    const codex = this.registry.engines.codex;
    if (!codex) throw Error("Codex 未连接");
    const cwd = join(this.state.dataDir, "workspaces", "memory-query");
    mkdirSync(cwd, {recursive:true});
    return askEngine(codex, {system, text, cwd, signal, timeoutMs:rewriteTimeoutMs, choice:{model:codexMemoryModel(), effort:"low"}});
  }
}
