import { readFileSync } from "node:fs";
import type { McpServerSpec } from "./client.js";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

/** ${VAR} 换成环境变量的值；没有这个变量就报错 */
function resolveVariables(value: string, env: NodeJS.ProcessEnv) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, variable: string) => {
    const replacement = env[variable];
    if (!replacement) throw new Error(`缺少环境变量 ${variable}`);
    return replacement;
  });
}

export function serverFromConfig(name: string, raw: unknown, env: NodeJS.ProcessEnv): McpServerSpec | null {
  if (!record(raw)) throw new Error("配置必须是对象");
  if (raw.enabled === false) return null;
  if (raw.enabled !== undefined && raw.enabled !== true) throw new Error("enabled 必须是布尔值");
  if (!/^[a-z][a-z0-9_-]{0,23}$/.test(name) || name === "fs") {
    throw new Error("服务名须以小写字母开头，最多 24 个字符，fs 为内置服务");
  }
  const allowTools = raw.allowTools;
  if (allowTools !== undefined && (!strings(allowTools) || allowTools.some((tool) => !tool.trim()))) {
    throw new Error("allowTools 必须是工具原名的数组");
  }
  if (raw.builtin !== undefined) {
    if (raw.builtin !== "obsidian") throw new Error("builtin 只能是 obsidian");
    if (typeof raw.vault !== "string" || !raw.vault.trim()) throw new Error("obsidian 需要 vault 文件夹");
    return { name, builtin: "obsidian", vault: raw.vault.trim(), allowTools };
  }
  if (raw.url !== undefined || raw.type === "http" || raw.type === "sse" || raw.type === "streamable-http") {
    if (typeof raw.url !== "string" || !/^https?:\/\/\S+$/i.test(raw.url.trim())) throw new Error("url 必须是完整的 http:// 或 https:// 地址");
    const headers: Record<string, string> = Object.create(null);
    if (raw.headers !== undefined) {
      if (!record(raw.headers)) throw new Error("headers 必须是对象");
      for (const [key, value] of Object.entries(raw.headers)) {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key) || typeof value !== "string") throw new Error("headers 必须使用合法的名字和字符串值");
        headers[key] = resolveVariables(value, env);
      }
    }
    let oauth: { clientId?: string; clientSecret?: string; scopes?: string[] } | undefined;
    if (raw.oauth !== undefined) {
      if (!record(raw.oauth)) throw new Error("oauth 必须是对象");
      const { clientId, clientSecret, scopes } = raw.oauth;
      if ((clientId !== undefined && typeof clientId !== "string") || (clientSecret !== undefined && typeof clientSecret !== "string") || (scopes !== undefined && !strings(scopes))) {
        throw new Error("oauth 只能有 clientId、clientSecret（字符串）和 scopes（字符串数组）");
      }
      oauth = { ...(clientId && { clientId: resolveVariables(clientId, env) }), ...(clientSecret && { clientSecret: resolveVariables(clientSecret, env) }), ...(scopes && { scopes }) };
    }
    return { name, url: resolveVariables(raw.url.trim(), env), type: raw.type === "sse" ? "sse" : "http", headers, allowTools, ...(oauth && { oauth }) };
  }
  if (raw.type !== undefined && raw.type !== "stdio") throw new Error("type 只能是 stdio、http 或 sse");
  if (typeof raw.command !== "string" || !raw.command.trim()) throw new Error("缺少 command");
  const args = raw.args ?? [];
  if (!strings(args)) throw new Error("args 必须是字符串数组");

  const childEnv: Record<string, string> = Object.create(null);
  if (raw.env !== undefined) {
    if (!record(raw.env)) throw new Error("env 必须是对象");
    for (const [key, value] of Object.entries(raw.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string") {
        throw new Error("env 必须使用合法的环境变量名和字符串值");
      }
      childEnv[key] = resolveVariables(value, env);
    }
  }
  return { name, command: raw.command, args, env: childEnv, allowTools };
}

export function configuredMcpServers(env: NodeJS.ProcessEnv = process.env): { servers: McpServerSpec[]; errors: string[] } {
  const servers: McpServerSpec[] = [];
  const errors: string[] = [];
  if (!env.KOMO_MCP_CONFIG) return { servers, errors };
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(env.KOMO_MCP_CONFIG, "utf8"));
  } catch {
    return { servers, errors: ["KOMO_MCP_CONFIG 无法读取，或文件不是有效的 JSON"] };
  }
  if (!record(config) || !record(config.mcpServers)) {
    return { servers, errors: ["KOMO_MCP_CONFIG 缺少 mcpServers 对象"] };
  }
  for (const [name, raw] of Object.entries(config.mcpServers)) {
    try {
      const server = serverFromConfig(name, raw, env);
      if (server) servers.push(server);
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : "无法加载配置"}`);
    }
  }
  return { servers, errors };
}
