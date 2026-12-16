/**
 * 有哪几种 MCP 服务、各自怎么连：子进程（stdio）、网址（Streamable HTTP，老服务用 SSE）、进程内的内置服务。
 * 连上以后的事（列工具、调用、风险等级）在 connection.ts；测试用 SDK 的 InMemoryTransport 走同一个 connectMcp。
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve, sep } from "node:path";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthSettings } from "./oauth.js";
import { connectMcp, type McpConnection } from "./connection.js";
import { connectObsidian } from "./obsidian.js";
import { REPO } from "../shared/paths.js";
import type { ToolDef } from "../tools/tool.js";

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
