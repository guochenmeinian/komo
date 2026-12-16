/**
 * 在任意传输上连一个 MCP 服务，把它的每个工具变成 ToolDef，循环像用内置工具一样用它。
 *
 *   名字      <server>__<tool>，不同服务的同名工具不会撞；不合 OpenAI 规则的字符换成 _
 *   参数      直接用服务给的 JSON Schema，pi-ai 的 validateToolCall 认普通 JSON Schema
 *   run       callTool，把返回内容里的文本拼起来；服务说 isError 就抛，循环会把错误交回模型
 *   risk      从服务给的 annotations 来（readOnlyHint / destructiveHint），权限模式按它决定要不要先问
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { riskFromAnnotations } from "../tools/permission.js";
import type { ToolDef } from "../tools/tool.js";

export interface McpConnection {
  name: string;
  tools: ToolDef[];
  close: () => Promise<void>;
}

/** OpenAI 要求工具名匹配 ^[a-zA-Z0-9_-]{1,64}$ */
export const toolName = (server: string, tool: string) => `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

/** 返回内容里只取文本；图片之类先占个位，等真有需要再说 */
function textOfResult(r: Record<string, unknown>): string {
  const parts = Array.isArray(r.content) ? (r.content as { type: string; text?: string }[]) : [];
  const text = parts.map((c) => (c.type === "text" ? c.text ?? "" : `[${c.type}]`)).join("\n");
  if (!text && r.structuredContent !== undefined) return JSON.stringify(r.structuredContent);
  return text;
}

/** 在任意传输上连一个 MCP 服务，返回它的工具 */
export async function connectMcp(name: string, transport: Transport, allowTools?: readonly string[]): Promise<McpConnection> {
  const client = new Client({ name: "komo", version: "0.1.0" });
  const listed: McpTool[] = [];
  try {
    await client.connect(transport);
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      listed.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    const missing = allowTools?.filter((tool) => !listed.some((entry) => entry.name === tool));
    if (missing?.length) throw new Error(`服务未找到已配置的工具：${missing.join(", ")}`);
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }

  const tools: ToolDef[] = listed.filter((t) => !allowTools || allowTools.includes(t.name)).map((t) => ({
    name: toolName(name, t.name),
    description: t.description ?? t.title ?? t.name,
    parameters: t.inputSchema,
    source: `mcp:${name}`,
    risk: riskFromAnnotations(t.annotations),
    run: async (args, ctx) => {
      const r = await client.callTool({ name: t.name, arguments: args as Record<string, unknown> }, undefined, { signal: ctx.signal });
      const text = textOfResult(r);
      if (r.isError) throw new Error(text || "MCP tool error");
      return text;
    },
  }));
  return { name, tools, close: () => client.close() };
}
