/**
 * 一个常驻的 `codex app-server` 进程，用你的 ChatGPT 登录跑 GPT-6.3。每次提问开一个独立线程，可以同时跑很多个。
 * 用项目自带的 Codex（0.180 起才能给模型传音频），不碰全局装的那个。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

type Frame = Record<string, any>;
export type Input = { type: "text"; text: string } | { type: "localAudio"; path: string } | { type: "localImage"; path: string };
export interface AskOptions {
  system: string;
  input: Input[];
  schema: object;
  effort?: "low" | "medium" | "high";
  signal?: AbortSignal;
  onText?: (soFar: string) => void;
}
/** 扒谱和聊天只依赖这个函数，测试里换成假的 */
export type Ask = <T>(o: AskOptions) => Promise<T>;

export const MODEL = "gpt-6.3-astra";
const TIMEOUT_MS = 10 * 60_000;
/** 只要它听和看：命令、联网、插件都关掉 */
const OFF = ["shell_tool", "unified_exec", "apps", "plugins", "view_image", "multi_agent", "goals", "image_generation", "sleep_tool", "code_mode", "code_mode_host",
  "browser_use", "browser_use_external", "computer_use", "in_app_browser", "hooks", "memories", "skill_search", "tool_suggest"];

/** 只走 HTTP。Codex 默认先试 WebSocket，代理不放行时每次请求要超时六轮、白等近两分钟才退回 HTTP */
const HTTP_ONLY = ['model_provider="komo"', 'model_providers.komo={name="OpenAI",base_url="https://chatgpt.com/backend-api/codex",wire_api="responses",requires_openai_auth=true,supports_websockets=false}'];

/** 你自己在 Codex 里配的 MCP 逐个关掉，空表会被合并，清不掉 */
function mcpOff() {
  let config = "";
  try { config = readFileSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"), "utf8"); } catch { /* 没有配置 */ }
  return [...new Set([...config.matchAll(/^\s*\[\s*mcp_servers\s*\.\s*("[^"]+"|'[^']+'|[\w-]+)/gm)].map((m) => m[1]))].map((n) => `mcp_servers.${n}.enabled=false`);
}

interface Turn { text: string; onText?: (t: string) => void; resolve: (text: string) => void; reject: (e: Error) => void }

export class Codex {
  private child?: ChildProcess;
  private ready?: Promise<void>;
  private counter = 0;
  private readonly waits = new Map<number, { resolve: (v: Frame) => void; reject: (e: Error) => void }>();
  private readonly turns = new Map<string, Turn>();

  constructor(private readonly dataDir: string) {}

  private launch() {
    const cli = createRequire(import.meta.url).resolve("@openai/codex/bin/codex.js");
    const args = [...HTTP_ONLY, ...OFF.map((f) => `features.${f}=false`), 'web_search="disabled"', ...mcpOff()].flatMap((c) => ["-c", c]);
    // 登录沿用 ~/.codex；数据库单独放，免得新版把旧版 Codex 的数据库升级掉
    const child = spawn(process.execPath, [cli, "app-server", "--listen", "stdio://", ...args], {
      cwd: this.dataDir, stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CODEX_SQLITE_HOME: this.dataDir },
    });
    this.child = child;
    child.stdin!.on("error", () => {});
    createInterface({ input: child.stdout! }).on("line", (line) => {
      let m: Frame;
      try { m = JSON.parse(line); } catch { return; }
      this.receive(m);
    });
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = this.ready = undefined;
      const error = new Error(why);
      for (const w of this.waits.values()) w.reject(error);
      for (const t of this.turns.values()) t.reject(error);
      this.waits.clear(); this.turns.clear();
    };
    child.on("error", (e) => gone(`Codex 启动失败：${e.message}`));
    child.on("close", () => gone("Codex 退出了，请重试"));
    return this.request("initialize", { clientInfo: { name: "komo", version: "0.1.0" } }).then(() => { this.send({ method: "initialized" }); });
  }

  private send(frame: Frame) { this.child?.stdin?.write(JSON.stringify(frame) + "\n"); }

  private request(method: string, params: Frame): Promise<Frame> {
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waits.delete(id); reject(new Error(`Codex 没有响应（${method}）`)); }, 60_000);
      this.waits.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.send({ id, method, params });
    });
  }

  private receive(m: Frame) {
    if (m.id !== undefined && !m.method) {
      const wait = this.waits.get(m.id);
      this.waits.delete(m.id);
      if (m.error) wait?.reject(new Error(explain(m.error.message))); else wait?.resolve(m.result);
      return;
    }
    // 工具都关了，不该有请求；万一有，一律拒绝
    if (m.id !== undefined) { this.send({ id: m.id, error: { code: -32601, message: "Not supported" } }); return; }
    const turn = this.turns.get(m.params?.threadId);
    if (!turn) return;
    if (m.method === "item/agentMessage/delta") { turn.text += m.params.delta ?? ""; turn.onText?.(turn.text); }
    if (m.method === "item/completed" && m.params.item?.type === "agentMessage") turn.text = m.params.item.text;
    if (m.method === "turn/completed") {
      const { status, error } = m.params.turn ?? {};
      if (status === "completed") turn.resolve(turn.text); else turn.reject(new Error(explain(error?.message)));
    }
  }

  ask: Ask = async <T>({ system, input, schema, effort = "low", signal, onText }: AskOptions): Promise<T> => {
    signal?.throwIfAborted();
    this.ready ??= this.launch().catch((e) => { this.ready = undefined; throw e; });
    await this.ready;
    const { thread } = await this.request("thread/start", { model: MODEL, cwd: this.dataDir, ephemeral: true, sandbox: "read-only", approvalPolicy: "never", developerInstructions: system });
    signal?.throwIfAborted();
    let timer: NodeJS.Timeout | undefined, onAbort: (() => void) | undefined, turnId: string | undefined;
    const interrupt = () => { if (turnId) this.request("turn/interrupt", { threadId: thread.id, turnId }).catch(() => {}); };
    const answer = new Promise<string>((resolve, reject) => {
      this.turns.set(thread.id, { text: "", onText, resolve, reject });
      timer = setTimeout(() => { interrupt(); reject(new Error("等了十分钟还没有结果，请重试")); }, TIMEOUT_MS);
      onAbort = () => { interrupt(); reject(new DOMException("已停止", "AbortError")); };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    answer.catch(() => {});
    try {
      const { turn } = await this.request("turn/start", {
        threadId: thread.id, effort, outputSchema: schema,
        input: input.map((i) => i.type === "text" ? { ...i, text_elements: [] } : i),
      });
      turnId = turn?.id;
      if (signal?.aborted) interrupt();
      const text = await answer;
      try { return JSON.parse(text) as T; } catch { throw new Error("模型返回的内容不完整，请重试"); }
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      this.turns.delete(thread.id);
    }
  };

  close() { this.child?.kill(); }
}

export function explain(message = "") {
  if (/unauthorized|401|not logged in|login|refresh token/i.test(message)) return "还没有登录 ChatGPT：在终端运行 codex login，再回来重试";
  if (/usage limit|rate limit|429|quota/i.test(message)) return "ChatGPT 的用量到上限了，过一会儿再重试";
  if (/model.*(not (found|supported|exist)|unavailable|access)/i.test(message)) return `这个账号暂时用不了 ${MODEL}（${message}）`;
  if (/stream disconnected|error sending request|connection|routing discovery/i.test(message)) return `连不上 OpenAI，请检查代理或网络（${message}）`;
  return message || "模型没有完成这次请求";
}
