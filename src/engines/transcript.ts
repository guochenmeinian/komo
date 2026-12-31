import { randomUUID } from "node:crypto";
import type { Message } from "@earendil-works/pi-ai";
import { hideClipPaths, stripContext } from "../harness/context.js";
import type { DriverKind } from "../shared/engine-id.js";
import type { Risk } from "../tools/permission.js";
import type { LiveTurn } from "./adapter-kit.js";
import type { SendTurnInput } from "./contract.js";
import { MAX_TOOL_CHARS } from "../tools/tool.js";

/** 外部引擎没有续接编号时，把 komo 会话最近的对话当背景交给它 */
export function nativePrompt(input: Pick<SendTurnInput, "history" | "context" | "text" | "modelText">, resumed: boolean) {
  const recent = resumed ? "" : input.history.filter((m) => m.role !== "toolResult").slice(-16)
    .map((m) => {
      const text = typeof m.content === "string" ? m.content : m.content.flatMap((x) => x.type === "text" ? [x.text] : []).join("\n");
      return text ? `[${m.role}] ${hideClipPaths(stripContext(text)).slice(0, 3000)}` : "";
    }).filter(Boolean).join("\n");
  return [recent && `Earlier conversation in Komo, for reference only:\n${recent}`, input.context, hideClipPaths(input.modelText ?? input.text)].filter(Boolean).join("\n\n");
}

/** Pi 接着 komo 会话跑时，去掉外部引擎留下的工具记录，只留它们的文字回复 */
export function piHistory(history: Message[]) {
  return history.flatMap((message): Message[] => {
    if (message.role === "toolResult" && message.toolName.startsWith("komo_native__")) return [];
    // Keep the original references, not the stale workspace snapshot alongside them.
    if (message.role === "user" && typeof message.content === "string" && message.content.startsWith("<context>\n")) {
      const body=stripContext(message.content);
      const prefix=message.content.slice(0,message.content.length-body.length);
      return [{...message,content:prefix.replace(/^  <workspace>\n[\s\S]*?^  <\/workspace>\n/m,"")+body}];
    }
    if (message.role !== "assistant" || message.api !== "komo-native") return [message];
    const content = message.content.filter((block) => block.type === "text");
    return content.length ? [{ ...message, content }] : [];
  });
}

export const NATIVE_TOOL_PREFIX = "komo_native__";
export const nativeToolName = (engine: DriverKind, name: string) => `${NATIVE_TOOL_PREFIX}${engine}__${name.replace(/[^\w-]/g, "_").slice(0, 42)}`;

const textLimit = 256_000;
const preview = (text: string, limit: number) => text.length > limit ? text.slice(0, limit) + "…" : text;
export const outputText = (value: unknown): string => typeof value === "string" ? value
  : Array.isArray(value) ? value.flatMap((block) => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n")
  : value == null ? "" : JSON.stringify(value);

/** 外部引擎一轮里的协议事件转成 RuntimeEvent：文字去重、工具按引擎的原始编号对上 komo 的条目编号 */
export class NativeItems {
  private readonly tools = new Map<string, { id: string; name: string; done: boolean }>();
  private readonly textByItem = new Map<string, string>();
  private streamed = false;

  constructor(private readonly engine: DriverKind, private readonly turn: LiveTurn) {}

  delta(id: string, text: string) {
    if (!text) return;
    const previous = this.textByItem.get(id) ?? "";
    const part = text.slice(0, Math.max(0, textLimit - previous.length));
    if (!part) return;
    this.textByItem.set(id, previous + part);
    this.streamed ||= !!part.trim();
    this.turn.emit({ type: "content.delta", itemId: id, streamKind: "assistant_text", delta: part });
  }

  /** 引擎给出整段文字：已经流式发过的只补后面的部分 */
  text(id: string, text: string) {
    const streamed = this.textByItem.get(id) ?? "";
    if (!streamed) this.delta(id, text);
    else if (text.startsWith(streamed)) this.delta(id, text.slice(streamed.length));
  }

  fallback(text: string) {
    if (!this.streamed) this.text("final", text);
  }

  start(rawId: string, name: string, input: Record<string, unknown>, running = true) {
    const known = this.tools.get(rawId);
    if (known) return known;
    const tool = { id: randomUUID(), name: nativeToolName(this.engine, name), done: false };
    this.tools.set(rawId, tool);
    this.turn.emit({ type: "item.started", itemId: tool.id, itemType: "tool", title: tool.name, input });
    if (running) this.turn.emit({ type: "item.updated", itemId: tool.id, itemType: "tool", status: "running" });
    return tool;
  }

  /** 引擎的沙盒要扩权：每次都问人 */
  /** explicit：引擎自己的写文件、跑命令，每次都问人；只读的（网页搜索）按 komo 的权限模式放行 */
  async approve(rawId: string, name: string, input: Record<string, unknown>, risk: Risk, explicit = true) {
    const tool = this.start(rawId, name, input, false);
    const behavior = await this.turn.ask(randomUUID(), { itemId: tool.id, tool: tool.name, input, risk, requiresExplicitApproval: explicit });
    if (behavior === "allow" && !tool.done && !this.turn.signal.aborted) this.turn.emit({ type: "item.updated", itemId: tool.id, itemType: "tool", status: "running" });
    return behavior;
  }

  end(rawId: string, ok: boolean, value: unknown) {
    const tool = this.tools.get(rawId);
    if (!tool || tool.done) return;
    tool.done = true;
    this.turn.emit({ type: "item.completed", itemId: tool.id, itemType: "tool", ok, output: preview(outputText(value), MAX_TOOL_CHARS) });
  }

  /** 没收到结果的工具按失败收尾 */
  close(error?: string) {
    for (const [rawId, tool] of this.tools) if (!tool.done) this.end(rawId, false, error || "引擎没有返回此操作的结果");
  }

  get toolCount() { return this.tools.size; }
}
