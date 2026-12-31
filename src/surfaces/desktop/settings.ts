/**
 * 桌面版的设置文件（userData/settings.json，只有本用户能读）：
 *   llm         默认的 Pi 用的接口：地址、key、模型（选了预设服务就多一个 preset）
 *   instances   另加的账号和接口，按实例编号存：{"claude-1a2b3c4d":{"kind":"account","name":"工作","home":"…"}}
 *   hidden      不在模型菜单里出现的引擎
 *   mcpServers  用户在设置里加的 MCP 服务，格式和 KOMO_MCP_CONFIG 的 mcpServers 一样
 *   workspace   新会话默认的工作目录（绝对路径）；不写就每个会话用自己的目录
 * 写入先写临时文件再改名，坏一半的文件不会出现。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { endpointFrom, readInstances, type EndpointConfig, type InstanceMap } from "../../engines/instances.js";

/** 两种：command（本机起一个程序）或 url（连一个网址）。env / headers 里是密钥，只存在这里，不发给界面 */
export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  type?: "http" | "sse";
  headers?: Record<string, string>;
  /** 网址服务用 OAuth 登录；给 clientId 就用自己注册的应用（Google），不给就动态注册（Notion） */
  oauth?: { clientId?: string; clientSecret?: string; scopes?: string[] };
  /** 内置服务：obsidian 读写 vault 这个文件夹 */
  builtin?: "obsidian";
  vault?: string;
  enabled?: boolean;
}

export type LlmSettings = EndpointConfig & { model: string };

export interface DesktopSettingsData {
  memoryProvider?: "api" | "codex";
  llm?: LlmSettings;
  profile?: {name:string; about:string; style:string};
  instances?: InstanceMap;
  hidden?: string[];
  mcpServers?: Record<string, McpServerConfig>;
  workspace?: string;
  /** 侧栏打开的工作区文件夹 */
  folder?: string;
  /** 旧版本留下的，启动时并入 folder */
  lastVault?: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function readLlm(value: unknown): LlmSettings | undefined {
  if (!record(value)) return undefined;
  try {
    const { model, ...rest } = endpointFrom(value);
    if (model) return { ...rest, model };
  } catch { /* 下面原样返回，让界面说清楚哪里不对 */ }
  const { baseUrl, apiKey, model } = value;
  return typeof baseUrl === "string" && typeof apiKey === "string" && typeof model === "string" ? { baseUrl, apiKey, model } : undefined;
}

export class DesktopSettings {
  data: DesktopSettingsData;

  constructor(private readonly file: string) {
    this.data = {};
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (record(raw)) {
        this.data = {
          llm: readLlm(raw.llm),
          memoryProvider: raw.memoryProvider === "api" || raw.memoryProvider === "codex" ? raw.memoryProvider : undefined,
          profile: record(raw.profile) ? { name:String(raw.profile.name ?? "").slice(0,60), about:String(raw.profile.about ?? "").slice(0,600), style:String(raw.profile.style ?? "").slice(0,400) } : undefined,
          instances: readInstances(raw.instances),
          hidden: Array.isArray(raw.hidden) ? raw.hidden.filter((id): id is string => typeof id === "string") : [],
          mcpServers: record(raw.mcpServers) ? raw.mcpServers as Record<string, McpServerConfig> : {},
          ...(typeof raw.workspace === "string" && { workspace: raw.workspace }),
          ...(typeof raw.lastVault === "string" && { lastVault: raw.lastVault }),
          ...(typeof raw.folder === "string" && { folder: raw.folder }),
        };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("无法读取 Komo 设置文件");
    }
  }

  get profile() { return this.data.profile; }
  get llm() { return this.data.llm; }
  get instances(): InstanceMap { return this.data.instances ?? {}; }
  get hidden() { return this.data.hidden ?? []; }
  get mcpServers() { return this.data.mcpServers ?? {}; }
  get workspace() { return this.data.workspace; }

  update(change: (data: DesktopSettingsData) => void) {
    const next: DesktopSettingsData = structuredClone(this.data);
    change(next);
    const temporary = `${this.file}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    this.data = next;
  }
}
