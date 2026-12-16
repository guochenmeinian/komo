/** komo agents 服务的 HTTP 协议：stdio 代理和 Pi 都走它。只听 127.0.0.1，每个请求带这一轮的 token */
export const AGENTS_PATHS = { list: "/agents/tools/list", call: "/agents/tools/call" } as const;
export const AGENTS_URL_ENV = "KOMO_AGENTS_URL";
export const AGENTS_TOKEN_ENV = "KOMO_AGENTS_TOKEN";

export interface AgentsToolInfo {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}

export interface AgentsCallResult { content: { type: "text"; text: string }[]; isError: boolean }
