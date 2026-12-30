/**
 * komo 的 agents 服务（对应 OpenMausBot 挂给每个引擎的 "agents" MCP 和 /api/internal/*）。
 *
 *   token     每个会话一个，引擎进程可以跨轮常驻；只在这个会话有一轮在跑时有效，跟着这一轮的根请求和委派深度。
 *             轮结束时失效，正在跑的工具调用一并取消。
 *             只有列清单不用等这一轮开始：Codex 预热时就来问工具，那时回绝，它整段对话都不再问
 *   tools     列出和调用都用同一个会话的工具范围，工具桥也受这个范围限制
 *   权限      每次调用都按这一轮的权限模式检查，要问人就在 komo 的界面里问
 */
import { FIND_TOOL, listedTools, unwrapCall } from "./bridge.js";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateToolCall } from "@earendil-works/pi-ai";
import type { EngineId } from "../../shared/engine-id.js";
import { riskOf, type Mode, type PermitResult } from "../../tools/permission.js";
import { toTool, type ToolDef } from "../../tools/tool.js";
import { AGENTS_PATHS, AGENTS_TOKEN_ENV, AGENTS_URL_ENV, type AgentsCallResult, type AgentsToolInfo } from "./protocol.js";
import type { AgentsMount } from "./protocol.js";
import { MAX_TOOL_CHARS } from "../../tools/tool.js";

export interface AgentsTurn {
  sessionId: string;
  turnId: string;
  /** 委派树的根：人发起的那一轮。委派出去的活和结果回来的那一轮都挂在同一个根下 */
  rootId: string;
  depth: number;
  engine: EngineId;
  mode: Mode;
}

export interface AgentsHostOptions {
  tools: (turn: AgentsTurn) => ToolDef[];
  /** 没有一轮在跑时，这个会话能用哪些工具；只用来列清单 */
  idleTools?: (sessionId: string) => ToolDef[];
  /** itemId 是调用方给的工具条目编号（Pi 有，经 MCP 来的调用没有） */
  permit: (turn: AgentsTurn, tool: ToolDef, args: unknown, itemId: string | undefined) => Promise<PermitResult>;
}

const PROXY = join(dirname(fileURLToPath(import.meta.url)), "mcp-proxy.mjs");
const MAX_BODY = 1_000_000;

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }

export class AgentsHost {
  private readonly server: Server;
  private readonly live = new Map<string, { turn: AgentsTurn; controller: AbortController }>();
  private readonly sessions = new Map<string, string>();
  readonly ready: Promise<void>;

  constructor(private readonly o: AgentsHostOptions) {
    this.server = createServer((req, res) => { void this.handle(req, res); });
    this.ready = new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => { this.server.unref(); resolve(); });
    });
  }

  get url() {
    const address = this.server.address() as AddressInfo | null;
    if (!address) throw new Error("agents 服务还没启动");
    return `http://127.0.0.1:${address.port}`;
  }

  /** 这个会话的挂载：常驻的引擎进程拿着它，轮与轮之间调用都被拒绝 */
  lease(sessionId: string): AgentsMount {
    let token = this.sessions.get(sessionId);
    if (!token) this.sessions.set(sessionId, token = randomBytes(32).toString("hex"));
    const url = this.url;
    return {
      url, token, command: process.execPath, args: [PROXY],
      env: { [AGENTS_URL_ENV]: url, [AGENTS_TOKEN_ENV]: token, ELECTRON_RUN_AS_NODE: "1" },
    };
  }

  /** 这一轮开始：会话的 token 生效，带上这一轮在委派树里的位置 */
  mint(turn: AgentsTurn): AgentsMount {
    const mount = this.lease(turn.sessionId);
    this.revoke(mount.token);
    this.live.set(mount.token, { turn, controller: new AbortController() });
    return mount;
  }

  revoke(token: string) {
    this.live.get(token)?.controller.abort();
    this.live.delete(token);
  }

  /** 让常驻引擎下次重新加载这个会话的工具列表。 */
  resetLease(sessionId: string) {
    const token = this.sessions.get(sessionId);
    if (token) this.revoke(token);
    this.sessions.delete(sessionId);
  }

  close() {
    for (const token of [...this.live.keys()]) this.revoke(token);
    this.sessions.clear();
    this.server.close();
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const address = this.server.address() as AddressInfo;
      if (req.method !== "POST") throw new HttpError(405, "POST only");
      if (req.headers.host !== `127.0.0.1:${address.port}`) throw new HttpError(403, "wrong host");
      const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? "")?.[1];
      const entry = token ? this.live.get(token) : undefined;
      const idle = !entry && token && req.url === AGENTS_PATHS.list && this.o.idleTools ? [...this.sessions].find(([, t]) => t === token)?.[0] : undefined;
      if (idle) return reply(res, 200, { tools: listedTools(this.o.idleTools!(idle)).map(info) });
      if (!entry) throw new HttpError(401, "this turn has ended; its token is no longer valid");
      const body = await readBody(req);
      if (req.url === AGENTS_PATHS.list) return reply(res, 200, { tools: listedTools(this.o.tools(entry.turn)).map(info) });
      if (req.url === AGENTS_PATHS.call) return reply(res, 200, await this.call(entry.turn, entry.controller.signal, body));
      throw new HttpError(404, "not found");
    } catch (error) {
      reply(res, error instanceof HttpError ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async call(turn: AgentsTurn, signal: AbortSignal, body: Record<string, unknown>): Promise<AgentsCallResult> {
    const tools = this.o.tools(turn), callable = [...tools, ...listedTools(tools).filter((t) => t.name === FIND_TOOL)];
    let text: string;
    let isError = false;
    const images:AgentsCallResult["content"]=[];
    try {
      const { name, args: raw } = unwrapCall(typeof body.name === "string" ? body.name : "", body.arguments);
      const tool = callable.find((t) => t.name === name);
      if (!tool) throw new Error(`unknown tool: ${name}`);
      const itemId = typeof body.itemId === "string" ? body.itemId : undefined;
      const args = validateToolCall(callable.map(toTool), { type: "toolCall", id: itemId ?? randomBytes(8).toString("hex"), name, arguments: (raw ?? {}) as Record<string, unknown> });
      const permit = await this.o.permit(turn, tool, args, itemId);
      if (!permit.allowed) throw new Error("the user denied this action. Do not retry it; tell the user what you wanted to do and ask how to proceed.");
      signal.throwIfAborted();
      text = String(await tool.run(args, { now: () => new Date(), signal, image:data=>images.push({type:"image",mimeType:"image/png",data}) }));
    } catch (error) {
      isError = true;
      text = `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (text.length > MAX_TOOL_CHARS) text = `${text.slice(0, MAX_TOOL_CHARS)}\n… [truncated ${text.length - MAX_TOOL_CHARS} chars]`;
    return { content: [{ type: "text", text }, ...(isError ? [] : images)], isError };
  }
}

function info(tool: ToolDef): AgentsToolInfo {
  const risk = typeof tool.risk === "function" ? undefined : riskOf(tool, {});
  return {
    name: tool.name, description: tool.description, inputSchema: tool.parameters,
    ...(risk && { annotations: risk === "read" ? { readOnlyHint: true } : { destructiveHint: risk === "destructive" } }),
  };
}

function readBody(req: IncomingMessage) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new HttpError(413, "request too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
        resolve(value as Record<string, unknown>);
      } catch { reject(new HttpError(400, "body must be a JSON object")); }
    });
    req.on("error", reject);
  });
}

function reply(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
