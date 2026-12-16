/**
 * MCP 客户端：连上 MCP 服务，列出它的工具，每个工具变成一个 ToolDef，循环像用内置工具一样用它。
 *
 *   名字      <server>__<tool>，不同服务的同名工具不会撞；不合 OpenAI 规则的字符换成 _
 *   参数      直接用服务给的 JSON Schema，pi-ai 的 validateToolCall 认普通 JSON Schema
 *   run       callTool，把返回内容里的文本拼起来；服务说 isError 就抛，循环会把错误交回模型
 *   risk      从服务给的 annotations 来（readOnlyHint / destructiveHint），权限模式按它决定要不要先问
 *
 * 传输：stdio（子进程），或者一个网址（Streamable HTTP，老服务用 SSE）；测试用 SDK 的 InMemoryTransport，同一个 connectMcp。
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthSettings } from "./mcp-oauth.js";
import { connectObsidian } from "./obsidian.js";
import { riskFromAnnotations } from "./permission.js";
import type { ToolDef } from "./tools.js";

export interface McpConnection {
  name: string;
  tools: ToolDef[];
  close: () => Promise<void>;
}

export interface StdioServer {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  allowTools?: readonly string[];
}

/** 网址上的服务：http 是 Streamable HTTP（大多数），sse 是老的 SSE；headers 一般放 Authorization */
export interface RemoteServer {
  name: string;
  url: string;
  type: "http" | "sse";
  headers?: Record<string, string>;
  oauth?: OAuthSettings;
  allowTools?: readonly string[];
}

/** 进程内的内置服务 */
export interface BuiltinServer {
  name: string;
  builtin: "obsidian";
  vault: string;
  allowTools?: readonly string[];
}

export type McpServerSpec = StdioServer | RemoteServer | BuiltinServer;
export const isRemote = (spec: McpServerSpec): spec is RemoteServer => "url" in spec;
export const isBuiltin = (spec: McpServerSpec): spec is BuiltinServer => "builtin" in spec;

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

/** 起一个子进程服务；服务的 stderr 丢掉，免得启动日志混进对话 */
export function connectStdio(s: StdioServer): Promise<McpConnection> {
  return connectMcp(s.name, new StdioClientTransport({
    command: s.command, args: s.args, env: { ...getDefaultEnvironment(), ...s.env }, stderr: "ignore",
  }), s.allowTools);
}

/** 连一个网址上的服务 */
export function connectRemote(s: RemoteServer, authProvider?: OAuthClientProvider): Promise<McpConnection> {
  const url = new URL(s.url);
  const requestInit = { headers: s.headers ?? {} };
  const transport = s.type === "sse" ? new SSEClientTransport(url, { requestInit, authProvider }) : new StreamableHTTPClientTransport(url, { requestInit, authProvider });
  return connectMcp(s.name, transport, s.allowTools);
}

/** 用登录回来的授权码换 token（存进 authProvider），之后重新连就是已登录 */
export async function finishRemoteAuth(s: RemoteServer, authProvider: OAuthClientProvider, code: string) {
  await new StreamableHTTPClientTransport(new URL(s.url), { authProvider }).finishAuth(code);
}

export const connectServer = (spec: McpServerSpec, authProvider?: OAuthClientProvider) =>
  isBuiltin(spec) ? connectObsidian(spec.name, spec.vault, spec.allowTools) : isRemote(spec) ? connectRemote(spec, authProvider) : connectStdio(spec);

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 文件系统根目录：KOMO_FS_ROOT，没给就是仓库里的 sandbox/，不存在就建。
 * 家目录本身和它的上级目录（比如 /）一律拒绝。
 */
export function fsRoot(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const root = env.KOMO_FS_ROOT ? resolve(env.KOMO_FS_ROOT) : resolve(REPO, "sandbox");
  const rel = relative(root, resolve(home));
  if (rel === "" || rel.split(sep)[0] !== "..") {
    throw new Error(`KOMO_FS_ROOT 不能是家目录或它的上级：${root}`);
  }
  mkdirSync(root, { recursive: true });
  return root;
}

/** 并行连所有服务；连不上的记下错误、跳过，不影响其他的 */
export async function loadMcp(servers: McpServerSpec[]): Promise<{ tools: ToolDef[]; connections: McpConnection[]; errors: string[]; close: () => Promise<void> }> {
  const results = await Promise.allSettled(servers.map((spec) => connectServer(spec)));
  const connections: McpConnection[] = [];
  const errors: string[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") connections.push(r.value);
    else errors.push(`${servers[i].name}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
  });
  return {
    tools: connections.flatMap((c) => c.tools), connections, errors,
    close: async () => { await Promise.allSettled(connections.map((c) => c.close())); },
  };
}
