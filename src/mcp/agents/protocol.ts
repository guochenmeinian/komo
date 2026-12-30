/** komo agents 服务的 HTTP 协议：stdio 代理和 Pi 都走它。只听 127.0.0.1，每个请求带这一轮的 token */
export const AGENTS_PATHS = { list: "/agents/tools/list", call: "/agents/tools/call" } as const;
export const AGENTS_URL_ENV = "KOMO_AGENTS_URL";
export const AGENTS_TOKEN_ENV = "KOMO_AGENTS_TOKEN";

/** komo 的 agents MCP 服务：记忆、定时任务、委派和用户配置的 MCP 工具。token 只在这一轮有效 */
export interface AgentsMount {
  url: string;
  token: string;
  /** 跑 stdio 代理的命令；Electron 里是带 ELECTRON_RUN_AS_NODE=1 的 Electron 本体 */
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface AgentsToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

export interface AgentsCallResult { content: ({ type: "text"; text: string } | { type:"image"; mimeType:"image/png"; data:string })[]; isError: boolean }
