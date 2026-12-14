/**
 * 网页界面的后端：只用 node:http。浏览器用 SSE 收 App 的事件，用 POST 发消息和操作。只听 127.0.0.1。
 *
 *   GET  /                 web/index.html（还有 /app.js /style.css）
 *   GET  /api/events       SSE：连上先发 snapshot（会话历史、模式、任务、记忆、待确认），之后是 App 的事件原样转发
 *   POST /api/send         {text}          发一条消息；正在回复时排队，结束后合并处理
 *   POST /api/approve      {id, answer}    回答权限确认 y / a / n
 *   POST /api/mode         {mode}
 *   POST /api/new          开新会话
 *   POST /api/session      {id}            换到旧会话
 *   POST /api/compact      马上折叠
 *   POST /api/task/cancel  {id}
 *   GET  /api/files        文件目录里的文件列表；GET /api/file?path=相对路径 预览一个（见 files.ts）
 *
 * 防别的网站借浏览器调用本机接口：Host 必须是 localhost / 127.0.0.1 加本端口（挡 DNS rebinding），
 * POST 必须是 application/json（跨站要先过预检，这里不答预检），带 Origin 时必须和 Host 一致。
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { App, AppEvent } from "./app.js";
import { contextTokens } from "./compact.js";
import { listFiles, readForPreview } from "./files.js";
import { MODE_LABEL, MODES, RISK_LABEL, type Answer, type Mode } from "./permission.js";
import { repeatLabel } from "./schedule.js";

export const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "web");
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

export interface ServerOptions {
  /** Langfuse trace 链接的前缀，例如 http://localhost:3200/project/komo/traces/ */
  traceBase?: string;
  webDir?: string;
}

/** 浏览器一连上就要的全部状态 */
export function snapshot(app: App, o: ServerOptions = {}) {
  const v = app.session.view();
  return {
    model: app.brain.model.id,
    channel: app.channel,
    root: app.root,
    traceBase: o.traceBase ?? null,
    session: { id: app.session.id, messages: app.session.messageCount, compacted: !!v.compaction, context: contextTokens(v), contextLimit: app.settings.triggerTokens },
    sessions: app.sessionList(),
    mode: app.perms.mode,
    modes: MODES.map((m) => ({ id: m, label: MODE_LABEL[m] })),
    riskLabels: RISK_LABEL,
    busy: app.busy,
    queued: app.inbox.size,
    approvals: app.pendingApprovals,
    history: app.history(),
    tasks: app.scheduler.list().map((t) => ({ ...t, repeat: repeatLabel(t.everyMinutes) })),
    memory: app.facts,
    tools: app.tools.map((t) => ({ name: t.name, source: t.source ?? "builtin", description: t.description })),
  };
}

const sameHost = (host: string | undefined, port: number) =>
  !!host && [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(host);

function send(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 1_000_000) throw new Error("body too large"); }
  const v: unknown = raw ? JSON.parse(raw) : {};
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("body must be a JSON object");
  return v as Record<string, unknown>;
}

const str = (v: unknown, name: string) => {
  if (typeof v !== "string") throw new Error(`${name} must be a string`);
  return v;
};

export function komoServer(app: App, o: ServerOptions = {}): Server {
  const clients = new Set<ServerResponse>();
  const webDir = o.webDir ?? WEB_DIR;
  const write = (res: ServerResponse, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // App 的事件原样转发；state 事件换成一份新的 snapshot（会话、模式、任务、记忆可能都变了）
  const off = app.on((e: AppEvent) => {
    for (const res of clients) {
      if (e.type === "state") write(res, "snapshot", snapshot(app, o));
      else write(res, "event", { ...e, queued: app.inbox.size });
    }
  });

  const server = createServer(async (req, res) => {
    const port = (server.address() as AddressInfo).port;
    if (!sameHost(req.headers.host, port)) return send(res, 403, { error: "bad host" });
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    if (req.method === "GET") {
      const file = STATIC[url.pathname];
      if (file) {
        res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" });
        return res.end(readFileSync(join(webDir, file[0])));
      }
      if (url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        write(res, "snapshot", snapshot(app, o));
        clients.add(res);
        const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
        req.on("close", () => { clearInterval(ping); clients.delete(res); });
        return;
      }
      if (url.pathname === "/api/state") return send(res, 200, snapshot(app, o));
      if (url.pathname === "/api/files") return send(res, 200, { files: listFiles(app.root) });
      if (url.pathname === "/api/file") {
        try {
          const f = readForPreview(app.root, url.searchParams.get("path") ?? "");
          // nosniff + sandbox：就算文件内容像网页，浏览器也不会当网页执行
          res.writeHead(200, { "content-type": f.type, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
          return res.end(f.body);
        } catch (e) {
          return send(res, 404, { error: e instanceof Error ? e.message : String(e) });
        }
      }
      return send(res, 404, { error: "not found" });
    }

    if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
    if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return send(res, 415, { error: "content-type must be application/json" });
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: "bad origin" });

    try {
      const body = await readJson(req);
      switch (url.pathname) {
        case "/api/send": {
          const text = str(body.text, "text").trim();
          if (!text) throw new Error("text is empty");
          app.post(text);
          return send(res, 200, { ok: true, queued: app.busy ? app.inbox.size : 0 });
        }
        case "/api/approve": {
          const answer = str(body.answer, "answer") as Answer;
          if (!["y", "a", "n"].includes(answer)) throw new Error("answer must be y, a or n");
          return send(res, app.answer(str(body.id, "id"), answer) ? 200 : 404, { ok: true });
        }
        case "/api/mode": app.setMode(str(body.mode, "mode") as Mode); return send(res, 200, { ok: true });
        case "/api/new": app.newSession(); return send(res, 200, { ok: true, id: app.session.id });
        case "/api/session": app.openSession(str(body.id, "id")); return send(res, 200, { ok: true });
        case "/api/compact": await app.compactNow(); return send(res, 200, { ok: true });
        case "/api/task/cancel": app.cancelTask(str(body.id, "id")); return send(res, 200, { ok: true });
        default: return send(res, 404, { error: "not found" });
      }
    } catch (e) {
      return send(res, 400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  server.on("close", () => { off(); for (const r of clients) r.end(); });
  return server;
}
