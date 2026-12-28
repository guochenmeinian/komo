/**
 * 一轮的 RuntimeEvent 折成会话里的消息（对应 OpenMausBot index.ts 里把事件转成消息行的那个 switch）。
 * Pi 每条消息都带 raw，原样存，下一轮它能接着跑；外部引擎按事件拼：文字攒成助手消息，工具拼成调用和结果两条。
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { DriverKind } from "../shared/engine-id.js";
import type { RuntimeEvent } from "../engines/contract.js";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export class TurnFold {
  private readonly raw: Message[] = [];
  private readonly built: Message[];
  private readonly names = new Map<string, string>();
  private buffer = "";
  private lastReply = "";
  private tools = 0;
  private assistants = 0;

  constructor(private readonly engine: DriverKind, user: string) {
    this.built = [{ role: "user", content: user, timestamp: Date.now() }];
  }

  private assistant(content: AssistantMessage["content"]): AssistantMessage {
    return { role: "assistant", content, api: "komo-native", provider: this.engine, model: this.engine, usage: zero, stopReason: "stop", timestamp: Date.now() };
  }

  private flush() {
    if (!this.buffer.trim()) { this.buffer = ""; return; }
    this.lastReply = this.buffer;
    this.built.push(this.assistant([{ type: "text", text: this.buffer }]));
    this.buffer = "";
  }

  add(event: RuntimeEvent) {
    if (event.raw) {
      this.raw.push(event.raw.payload);
      if (event.raw.payload.role === "assistant") {
        this.assistants++;
        const text = event.raw.payload.content.flatMap((c) => c.type === "text" ? [c.text] : []).join("");
        if (text) this.lastReply = text;
      }
      return;
    }
    switch (event.type) {
      case "content.delta":
        if (event.streamKind === "assistant_text") this.buffer = (event.replace ? "" : this.buffer) + event.delta;
        break;
      case "item.started":
        this.flush();
        this.tools++;
        this.names.set(event.itemId!, event.title);
        this.built.push(this.assistant([{ type: "toolCall", id: event.itemId!, name: event.title, arguments: (event.input ?? {}) as Record<string, unknown> }]));
        break;
      case "item.completed":
        if (event.itemType === "tool") {
          this.built.push({ role: "toolResult", toolCallId: event.itemId!, toolName: this.names.get(event.itemId!) ?? "tool", content: [{ type: "text", text: event.output }], isError: !event.ok, timestamp: Date.now() });
        } else if (event.itemType === "user_message") {
          this.flush();
          this.built.push({ role: "user", content: event.text, timestamp: Date.now() });
        }
        break;
    }
  }

  /** 这一轮要追加进会话的消息 */
  messages(): Message[] {
    this.flush();
    return this.raw.length ? this.raw : this.built;
  }

  get reply() { this.flush(); return this.lastReply; }
  /** Pi 是模型调用次数，外部引擎是工具调用次数 */
  get steps() { return this.raw.length ? this.assistants : this.tools; }
}
