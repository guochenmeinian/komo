/**
 * 运行中管理 MCP 服务（桌面版）：内置文件服务、KOMO_MCP_CONFIG 里的、设置里加的。
 * 每个服务单独连、单独断；连上或断开后把所有工具交给 App（setExtraTools），下一轮就能用。
 *
 *   来源      env（环境变量里的配置文件，只读）、settings（设置页加的，能改能删）
 *   状态      connecting → connected / failed；关掉的是 off
 *   密钥      env 和 headers 的值只存在设置文件里，界面只拿到名字；保存时留空的值沿用已存的
 *   新加的    先关着连一次，连得上才打开（照 OpenMausBot：A new server is turned on once it answers）
 */
import type { DesktopSettings, McpServerConfig } from "./settings.js";
import { configuredMcpServers, serverFromConfig } from "../../mcp/config.js";
import { execFileSync } from "node:child_process";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { connectServer, finishRemoteAuth, isBuiltin, isRemote, type McpServerSpec, type RemoteServer } from "../../mcp/client.js";
import type { McpConnection } from "../../mcp/connection.js";
import { FileOAuthProvider, waitForCode } from "../../mcp/oauth.js";
import { obsidianVault } from "../../mcp/obsidian.js";
import type { ToolDef } from "../../tools/tool.js";

export type McpSource = "env" | "settings";
export type McpStatus = "connecting" | "connected" | "failed" | "off";

interface Entry {
  name: string;
  source: McpSource;
  spec: McpServerSpec | null;
  config?: McpServerConfig;
  enabled: boolean;
  status: McpStatus;
  error?: string;
  connection?: McpConnection;
  auth?: FileOAuthProvider;
  needsSignIn?: boolean;
  seq: number;
}

export interface McpServerView {
  name: string;
  source: McpSource;
  transport: "stdio" | "remote" | "builtin";
  vault: string;
  /** OAuth 服务：已登录、需要登录；不用登录的是 null */
  signIn: "signed_in" | "needed" | null;
  command: string;
  args: string[];
  url: string;
  type: "http" | "sse";
  envKeys: string[];
  headerKeys: string[];
  enabled: boolean;
  status: McpStatus;
  error: string | null;
  tools: string[];
}

const CONNECT_TIMEOUT = 60_000;
const errText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function withTimeout<T>(promise: Promise<T>, ms: number, onLate: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => { done = true; reject(new Error(`${Math.round(ms / 1000)} 秒内没有连上`)); }, ms);
    promise.then((value) => {
      if (done) onLate(value);
      else { clearTimeout(timer); resolve(value); }
    }, (error) => { if (!done) { clearTimeout(timer); reject(error); } });
  });
}

/** 界面送来的一个服务：值留空的密钥表示「沿用已存的」 */
export interface McpServerInput {
  transport?: "stdio" | "remote";
  command?: string;
  args?: string[];
  url?: string;
  type?: "http" | "sse";
  env?: Record<string, string>;
  headers?: Record<string, string>;
  oauth?: McpServerConfig["oauth"];
  builtin?: "obsidian";
  vault?: string;
}

/** 照 OpenMausBot 能一键加的服务 */
export type McpPreset = "notion" | "github" | "gmail" | "google-calendar" | "google-drive" | "obsidian";
const GOOGLE: Record<string, { url: string; scopes: string[] }> = {
  gmail: { url: "https://gmailmcp.googleapis.com/mcp/v1", scopes: ["gmail.readonly", "gmail.compose", "gmail.modify"] },
  "google-calendar": { url: "https://calendarmcp.googleapis.com/mcp/v1", scopes: ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly", "calendar.events"] },
  "google-drive": { url: "https://drivemcp.googleapis.com/mcp/v1", scopes: ["drive.readonly", "drive.file"] },
};

export class MissingGithubToken extends Error {}

function githubToken(given?: string): string {
  if (given?.trim()) return given.trim();
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (token) return token;
  try { return execFileSync("gh", ["auth", "token", "--hostname", "github.com"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { throw new MissingGithubToken("请先登录 GitHub"); }
}

function keepSaved(next: Record<string, string> | undefined, saved: Record<string, string> | undefined) {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(next ?? {})) {
    const name = key.trim();
    if (!name) continue;
    const kept = value === "" ? saved?.[name] : value;
    if (kept === undefined || kept === "") throw new Error(`请填写 ${name} 的值，或者删掉这一行`);
    out[name] = kept;
  }
  return out;
}

const shortName = (server: string, tool: ToolDef) => tool.name.startsWith(`${server}__`) ? tool.name.slice(server.length + 2) : tool.name;

export class McpManager {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly settings: DesktopSettings, private readonly changed: (tools: ToolDef[]) => void, private readonly authFile?: string) {
    const configured = configuredMcpServers();
    for (const spec of configured.servers) {
      this.entries.set(spec.name, { name: spec.name, source: "env", spec, enabled: true, status: "connecting", seq: 0 });
    }
    for (const line of configured.errors) {
      const name = line.split(":")[0];
      if (!this.entries.has(name)) this.entries.set(name, { name, source: "env", spec: null, enabled: true, status: "failed", error: line.slice(name.length + 1).trim(), seq: 0 });
    }
    for (const [name, config] of Object.entries(settings.mcpServers)) {
      if (this.entries.has(name)) continue;
      this.entries.set(name, this.settingsEntry(name, config));
    }
  }

  private settingsEntry(name: string, config: McpServerConfig): Entry {
    const enabled = config.enabled !== false;
    try {
      const spec = serverFromConfig(name, { ...config, enabled: true }, process.env);
      const auth = spec && isRemote(spec) && spec.oauth && this.authFile ? new FileOAuthProvider(this.authFile, spec.url, spec.oauth) : undefined;
      return { name, source: "settings", spec, config, enabled, status: enabled ? "connecting" : "off", seq: 0, ...(auth && { auth }) };
    } catch (error) {
      return { name, source: "settings", spec: null, config, enabled, status: enabled ? "failed" : "off", error: errText(error), seq: 0 };
    }
  }

  /** 后台连所有开着的服务；不等它们 */
  start() {
    return Promise.allSettled([...this.entries.values()].filter((entry) => entry.enabled && entry.spec).map((entry) => this.connect(entry)));
  }

  private publish() { this.changed(this.tools()); }

  tools(): ToolDef[] {
    return [...this.entries.values()].flatMap((entry) => entry.status === "connected" ? entry.connection?.tools ?? [] : []);
  }

  list(): McpServerView[] {
    return [...this.entries.values()].map((entry) => {
      const spec = entry.spec;
      const remote = spec ? isRemote(spec) : !!entry.config?.url;
      const stdio = spec && !isRemote(spec) && !isBuiltin(spec) ? spec : undefined;
      return {
        name: entry.name,
        source: entry.source,
        transport: (spec ? isBuiltin(spec) : entry.config?.builtin) ? "builtin" as const : remote ? "remote" as const : "stdio" as const,
        vault: spec && isBuiltin(spec) ? spec.vault : entry.config?.vault ?? "",
        signIn: entry.auth ? entry.needsSignIn ? "needed" as const : entry.auth.tokens() ? "signed_in" as const : "needed" as const : null,
        command: stdio?.command ?? entry.config?.command ?? "",
        args: stdio?.args ?? entry.config?.args ?? [],
        url: spec && isRemote(spec) ? spec.url : entry.config?.url ?? "",
        type: spec && isRemote(spec) ? spec.type : entry.config?.type === "sse" ? "sse" as const : "http" as const,
        // 密钥只给名字
        envKeys: Object.keys(entry.config?.env ?? stdio?.env ?? {}),
        headerKeys: Object.keys(entry.config?.headers ?? (spec && isRemote(spec) ? spec.headers : undefined) ?? {}),
        enabled: entry.enabled,
      status: entry.status,
      error: entry.error ?? null,
        tools: entry.status === "connected" ? (entry.connection?.tools ?? []).map((tool) => shortName(entry.name, tool)) : [],
      };
    });
  }

  private async disconnect(entry: Entry) {
    const connection = entry.connection;
    entry.connection = undefined;
    await connection?.close().catch(() => {});
  }

  private async connect(entry: Entry) {
    const seq = ++entry.seq;
    await this.disconnect(entry);
    if (!entry.spec) return;
    entry.status = "connecting";
    entry.error = undefined;
    this.publish();
    try {
      const connection = await withTimeout(connectServer(entry.spec, entry.auth), CONNECT_TIMEOUT, (late) => void late.close().catch(() => {}));
      if (seq !== entry.seq || this.entries.get(entry.name) !== entry) { await connection.close().catch(() => {}); return; }
      entry.connection = connection;
      entry.status = "connected";
      entry.needsSignIn = false;
    } catch (error) {
      if (seq !== entry.seq) return;
      entry.status = "failed";
      entry.needsSignIn = error instanceof UnauthorizedError || (!!entry.auth && /unauthori[sz]ed|401/i.test(errText(error)));
      entry.error = entry.needsSignIn ? "需要登录" : errText(error);
    }
    this.publish();
  }

  private editable(name: string) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`没有这个服务：${name}`);
    if (entry.source !== "settings") throw new Error("这个服务来自 KOMO_MCP_CONFIG，请在那个文件里修改");
    return entry;
  }

  /** 界面的输入变成要存的配置；密钥留空的沿用 saved 里的 */
  private configFrom(input: McpServerInput, saved?: McpServerConfig): McpServerConfig {
    if (input.builtin ?? saved?.builtin) return { builtin: "obsidian", vault: input.vault ?? saved?.vault ?? "" };
    const remote = input.transport === "remote" || (!input.transport && !!input.url);
    const oauth = input.oauth ?? saved?.oauth;
    return remote
      ? { url: input.url?.trim() ?? "", type: input.type === "sse" ? "sse" : "http", headers: keepSaved(input.headers, saved?.headers), ...(oauth && { oauth }) }
      : { command: input.command?.trim() ?? "", args: (input.args ?? []).filter((arg) => arg !== ""), env: keepSaved(input.env, saved?.env) };
  }

  /** 新加或修改；改名时传 previous。改的立刻重连；新加的先试，连得上才打开 */
  async save(name: string, input: McpServerInput, previous?: string) {
    const fresh = !previous;
    const existing = this.entries.get(name);
    if (existing && name !== previous) throw new Error(`已经有叫 ${name} 的服务了`);
    const before = previous ? this.editable(previous) : undefined;
    const config = { ...this.configFrom(input, before?.config), enabled: fresh ? false : before?.enabled !== false };
    serverFromConfig(name, { ...config, enabled: true }, process.env); // 先校验，不合法就抛
    this.settings.update((data) => {
      data.mcpServers ??= {};
      if (previous && previous !== name) delete data.mcpServers[previous];
      data.mcpServers[name] = config;
    });
    if (before) { before.seq++; void this.disconnect(before); this.entries.delete(previous!); }
    const entry = this.settingsEntry(name, config);
    this.entries.set(name, entry);
    if (fresh) {
      // 关着先连一次：连上了就打开并留着这条连接
      await this.connect(entry);
      if (entry.status === "connected") {
        entry.enabled = true;
        this.settings.update((data) => { const saved = data.mcpServers?.[name]; if (saved) saved.enabled = true; });
        if (entry.config) entry.config.enabled = true;
      } else if (this.entries.get(name) === entry) {
        entry.error = entry.error ? `连不上，所以先关着：${entry.error}` : "连不上，所以先关着";
        entry.status = "failed";
      }
      this.publish();
    } else if (entry.enabled && entry.spec) void this.connect(entry);
    else this.publish();
  }

  remove(name: string) {
    const entry = this.editable(name);
    entry.seq++;
    this.entries.delete(name);
    this.settings.update((data) => { delete data.mcpServers?.[name]; });
    void this.disconnect(entry).then(() => this.publish());
    this.publish();
  }

  setEnabled(name: string, enabled: boolean) {
    const entry = this.editable(name);
    this.settings.update((data) => {
      const config = data.mcpServers?.[name];
      if (config) config.enabled = enabled;
    });
    entry.enabled = enabled;
    if (entry.config) entry.config.enabled = enabled;
    if (!enabled) {
      entry.seq++;
      entry.status = "off";
      entry.error = undefined;
      void this.disconnect(entry).then(() => this.publish());
      this.publish();
    } else if (entry.spec) void this.connect(entry);
    else { entry.status = "failed"; this.publish(); }
  }

  reconnect(name: string) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`没有这个服务：${name}`);
    if (!entry.enabled) throw new Error("服务已关闭");
    if (!entry.spec) throw new Error(entry.error ?? "配置有误");
    void this.connect(entry);
  }

  /** 不保存，只试着连一下，返回它提供的工具。input 不给就试已存的那个 */
  async test(name: string, input?: McpServerInput, previous?: string): Promise<string[]> {
    let spec: McpServerSpec | null;
    if (input) {
      const saved = previous ? this.entries.get(previous)?.config : undefined;
      spec = serverFromConfig(name || "test", { ...this.configFrom(input, saved), enabled: true }, process.env);
    } else {
      const entry = this.entries.get(name);
      if (!entry) throw new Error(`没有这个服务：${name}`);
      if (!entry.spec) throw new Error(entry.error ?? "配置有误");
      spec = entry.spec;
    }
    if (!spec) throw new Error("配置有误");
    const connection = await withTimeout(connectServer(spec), CONNECT_TIMEOUT, (late) => void late.close().catch(() => {}));
    try { return connection.tools.map((tool) => shortName(spec.name, tool)); } finally { await connection.close().catch(() => {}); }
  }

  /** 一键加 OpenMausBot 那几个服务；要 OAuth 的接着打开浏览器登录 */
  async addPreset(preset: McpPreset, o: { token?: string; vault?: string; clientId?: string; clientSecret?: string } = {}) {
    if (preset === "obsidian") {
      if (!o.vault) throw new Error("请选 Obsidian vault 文件夹");
      return this.save("obsidian", { builtin: "obsidian", vault: obsidianVault(o.vault) });
    }
    if (preset === "github") {
      await this.save("github", { transport: "remote", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: `Bearer ${githubToken(o.token)}` } });
      const entry = this.entries.get("github");
      if (entry?.status !== "connected") throw new Error(entry?.error || "未能连接 GitHub，请重试");
      return;
    }
    if (preset === "notion") {
      await this.save("notion", { transport: "remote", url: "https://mcp.notion.com/mcp", oauth: {} });
      return this.signIn("notion");
    }
    const google = GOOGLE[preset];
    const clientId = o.clientId || process.env.GOOGLE_CLIENT_ID, clientSecret = o.clientSecret || process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId) throw new Error("Google 的 MCP 需要你自己的 OAuth 客户端：填 Client ID 和 Secret，或在 .env 里设 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET");
    await this.save(preset, { transport: "remote", url: google.url, oauth: { clientId, ...(clientSecret && { clientSecret }), scopes: google.scopes.map((s) => `https://www.googleapis.com/auth/${s}`) } });
    return this.signIn(preset);
  }

  /** 打开浏览器登录，回来后换 token、连上并打开这个服务 */
  async signIn(name: string) {
    const entry = this.editable(name);
    const spec = entry.spec;
    if (!entry.auth || !spec || !isRemote(spec)) throw new Error("这个服务不用登录");
    const callback = waitForCode();
    entry.auth.interactive = true;
    try {
      const probe = await connectServer(spec, entry.auth).catch((error: unknown) => { if (error instanceof UnauthorizedError) return null; throw error; });
      if (probe) await probe.close();
      else await finishRemoteAuth(spec as RemoteServer, entry.auth, await callback.code);
    } finally {
      entry.auth.interactive = false;
      callback.cancel();
    }
    if (!entry.enabled) this.setEnabled(name, true);
    else await this.connect(entry);
  }

  signOut(name: string) {
    const entry = this.editable(name);
    entry.auth?.signOut();
    entry.needsSignIn = true;
    void this.disconnect(entry).then(() => { entry.status = "failed"; entry.error = "需要登录"; this.publish(); });
  }

  async close() {
    await Promise.allSettled([...this.entries.values()].map((entry) => { entry.seq++; return this.disconnect(entry); }));
  }
}
