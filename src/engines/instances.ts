/**
 * 引擎实例的设置，照 OpenMausBot 的 server/config.ts、claude-accounts.ts、claude-endpoints.ts、codex-endpoints.ts（Apache-2.0）。
 *
 *   account   同一个 CLI 的另一个账号：自己的登录目录（CLAUDE_CONFIG_DIR / CODEX_HOME），登录由 CLI 自己管
 *   endpoint  CLI 接到别的地址：自己的地址、key、模型，不读也不碰这台电脑上的登录
 *   api       komo 自己的循环（Pi）直接接一家 API
 *
 * 另加的实例不继承 ANTHROPIC_* / OPENAI_* 这些环境变量：不然一个环境里的 key 会让所有账号都按量计费。
 */
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { driverOf, type DriverKind, type EngineId } from "../shared/engine-id.js";
import { engineEnvironment } from "./transport.js";

export type NativeDriver = Exclude<DriverKind, "pi">;

export interface EndpointConfig {
  /** API 服务的预设编号（openai、deepseek…）；自己填地址的没有 */
  preset?: string;
  baseUrl: string;
  apiKey: string;
  /** 默认模型 */
  model?: string;
  /** 能选的模型：接口列出来的，或者手填的 */
  models?: string[];
  /** Claude Code 的 Opus / Sonnet / Haiku / 小任务各用接口的哪个模型 */
  opus?: string;
  sonnet?: string;
  haiku?: string;
  smallFast?: string;
}

export interface InstanceConfig {
  kind: "account" | "endpoint" | "api";
  name: string;
  /** account 的登录目录，endpoint 的会话目录 */
  home?: string;
  endpoint?: EndpointConfig;
}
export type InstanceMap = Record<EngineId, InstanceConfig>;

/** 默认实例会从环境里接过去的登录变量 */
export const AUTH_ENV: Record<NativeDriver, string[]> = {
  codex: ["CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL"],
  claude: ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"],
};
export const CODEX_KEY_ENV = "KOMO_CODEX_API_KEY";
const TIERS = [["opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"], ["sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"], ["haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"], ["smallFast", "ANTHROPIC_SMALL_FAST_MODEL"]] as const;

export const newInstanceId = (driver: DriverKind): EngineId => `${driver}-${randomUUID().slice(0, 8)}`;

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const CONTROL = /[\p{Cc}\p{Cf}]/u;

export function instanceName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new Error("请填写名称");
  if (name.length > 60 || CONTROL.test(name)) throw new Error("名称太长或有看不见的字符");
  return name;
}

export function baseUrlOf(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  let url: URL;
  try { url = new URL(text); } catch { throw new Error("请填写完整的 http:// 或 https:// 地址"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("地址只能是 http(s)，不能带账号、参数或 #");
  return url.href.replace(/\/+$/, "");
}

const MODEL = /^[\w~@][\w./:@+~[\]-]{0,159}$/;
export function modelId(value: unknown): string | undefined {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id) return undefined;
  if (!MODEL.test(id)) throw new Error(`「${id.slice(0, 40)}」不像模型编号`);
  return id;
}

/** 表单里的接口设置。key 留空表示沿用已存的；地址换了主机就必须重填，存着的 key 只属于原来那个地址 */
export function endpointFrom(input: unknown, saved?: EndpointConfig): EndpointConfig {
  const raw = record(input) ? input : {};
  const baseUrl = baseUrlOf(raw.baseUrl);
  const typed = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
  if (typed.length > 4096 || CONTROL.test(typed)) throw new Error("API key 里有看不见的字符，请重新复制");
  if (!typed && saved && new URL(saved.baseUrl).origin !== new URL(baseUrl).origin) throw new Error("地址换了，请重新填写这个地址的 API key");
  const apiKey = typed || saved?.apiKey;
  if (!apiKey) throw new Error("请填写 API key");
  const models = Array.isArray(raw.models) ? raw.models.flatMap((m) => { try { return modelId(m) ?? []; } catch { return []; } }).slice(0, 1000)
    : saved && saved.baseUrl === baseUrl ? saved.models : undefined;
  const out: EndpointConfig = { baseUrl, apiKey };
  if (typeof raw.preset === "string" && raw.preset) out.preset = raw.preset;
  const model = modelId(raw.model);
  if (model) out.model = model;
  if (models?.length) out.models = [...new Set(models)];
  for (const [field] of TIERS) { const id = modelId(raw[field]); if (id) out[field] = id; }
  return out;
}

/** 从设置文件读回来；坏掉的一条不影响其他的 */
export function readInstances(value: unknown): InstanceMap {
  if (!record(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([id, raw]): [string, InstanceConfig][] => {
    const driver = driverOf(id);
    if (!driver || driver === id || !record(raw)) return [];
    try {
      const name = instanceName(raw.name);
      const home = typeof raw.home === "string" && isAbsolute(raw.home) ? raw.home : undefined;
      if (raw.kind === "account" && driver !== "pi" && home) return [[id, { kind: "account", name, home }]];
      if (raw.kind === "endpoint" && driver !== "pi" && home) return [[id, { kind: "endpoint", name, home, endpoint: endpointFrom(raw.endpoint) }]];
      if (raw.kind === "api" && driver === "pi") return [[id, { kind: "api", name, endpoint: endpointFrom(raw.endpoint) }]];
    } catch { /* 这一条坏了就不要 */ }
    return [];
  }));
}

const canonical = (path: string) => { try { return realpathSync.native(path); } catch { return resolve(path); } };
const defaultHome = (driver: NativeDriver) => driver === "claude"
  ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude") : process.env.CODEX_HOME || join(homedir(), ".codex");

/** 账号的登录目录：不给就用 komo 自己的；两个账号不能共用一个，不然退出一个会把另一个也退掉 */
export function accountHome(driver: NativeDriver, id: EngineId, instances: InstanceMap, root: string, given?: unknown): string {
  let home = join(root, id);
  if (typeof given === "string" && given.trim()) {
    home = given.trim().replace(/^~(?=\/|$)/, homedir());
    if (!isAbsolute(home) || CONTROL.test(home)) throw new Error("请填写绝对路径，或者以 ~/ 开头");
  }
  const mine = canonical(home);
  if (mine === canonical(defaultHome(driver)) || Object.entries(instances).some(([other, c]) => other !== id && driverOf(other) === driver && c.home && canonical(c.home) === mine)) {
    throw new Error("这个目录已经是另一个账号的了，换一个目录");
  }
  return home;
}

/** 实例自己的环境变量；默认实例没有（它跟着这台电脑的登录走） */
export function instanceEnv(id: EngineId, config: InstanceConfig | undefined): Record<string, string> | undefined {
  if (!config?.home) return undefined;
  const { home, endpoint } = config;
  if (driverOf(id) === "codex") return { CODEX_HOME: home, CODEX_SQLITE_HOME: home, ...(endpoint && { [CODEX_KEY_ENV]: endpoint.apiKey }) };
  return {
    CLAUDE_CONFIG_DIR: home,
    ...(endpoint && {
      ANTHROPIC_BASE_URL: endpoint.baseUrl,
      ANTHROPIC_API_KEY: endpoint.apiKey,
      ...(new URL(endpoint.baseUrl).hostname !== "api.anthropic.com" && { ANTHROPIC_AUTH_TOKEN: endpoint.apiKey }),
      ...(endpoint.model && { ANTHROPIC_MODEL: endpoint.model }),
      ...Object.fromEntries(TIERS.flatMap(([field, key]) => endpoint[field] ? [[key, endpoint[field]!]] : [])),
    }),
  };
}

/** 跑这个实例的 CLI（登录、查状态）用的完整环境 */
export const cliEnvironment = (id: EngineId, env?: Record<string, string>) =>
  ({ ...engineEnvironment(env ? [] : AUTH_ENV[driverOf(id) as NativeDriver]), ...env, NO_COLOR: "1" });

/** Codex 接 Responses 接口的启动参数；key 只写变量名，不出现在进程参数里 */
export function codexEndpointArgs(endpoint: EndpointConfig): string[] {
  const p = "model_providers.komo_endpoint", q = JSON.stringify;
  return ["-c", 'model_provider="komo_endpoint"', "-c", `${p}.name="Komo endpoint"`, "-c", `${p}.base_url=${q(endpoint.baseUrl)}`,
    "-c", `${p}.env_key=${q(CODEX_KEY_ENV)}`, "-c", `${p}.wire_api="responses"`, "-c", `${p}.requires_openai_auth=false`,
    "-c", `${p}.supports_websockets=false`, "-c", 'cli_auth_credentials_store="ephemeral"'];
}

/** 给界面看的接口设置：有没有存 key，不给 key 本身 */
export function endpointView(endpoint: EndpointConfig) {
  const { apiKey, ...rest } = endpoint;
  return { ...rest, hasKey: !!apiKey };
}

/** 一个实例能选的模型：接口列出的加上手填的 */
export const endpointModels = (e: EndpointConfig) =>
  [...new Set([e.model, e.opus, e.sonnet, e.haiku, e.smallFast, ...e.models ?? []].filter((m): m is string => !!m))];
