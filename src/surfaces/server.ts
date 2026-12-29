/**
 * 网页界面的后端：只用 node:http。浏览器用 SSE 收 App 的事件，用 POST 发消息和操作。只听 127.0.0.1。
 *
 *   GET  /                 web/index.html（还有 /app.js /style.css）
 *   GET  /api/events       SSE：连上先发 snapshot（会话历史、模式、任务、记忆、待确认），之后是 App 的事件原样转发
 *   POST /api/send         {text, sessionId, sendId}          发一条消息；正在回复时排队，结束后合并处理
 *   POST /api/approve      {id, answer}    回答权限确认 y / a / n
 *   POST /api/mode         {mode}
 *   POST /api/new          开新会话
 *   POST /api/session      {id}            换到旧会话
 *   POST /api/turn/retry   重试中断或失败的消息
 *   POST /api/task/cancel  {id}
 *   GET  /api/files        文件目录里的文件列表；GET /api/file?path=相对路径 预览一个（见 files.ts）
 *
 * 防别的网站借浏览器调用本机接口：Host 必须是 localhost / 127.0.0.1 加本端口（挡 DNS rebinding），
 * POST 必须是 application/json（跨站要先过预检，这里不答预检），带 Origin 时必须和 Host 一致。
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { REPO } from "../shared/paths.js";
import type { App } from "../runtime/app.js";
import { listFiles, readForPreview } from "./files.js";
import type { Answer, Mode } from "../tools/permission.js";
import { SendConflict } from "../runtime/turn-store.js";
import { Conversations } from "./conversations.js";

export { snapshot } from "./presentation.js";

export const WEB_DIR = join(REPO, "web");
const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/activity.js": ["activity.js", "text/javascript; charset=utf-8"],
  "/render.js": ["render.js", "text/javascript; charset=utf-8"],
  "/session-tools.js": ["session-tools.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/render.css": ["render.css", "text/css; charset=utf-8"],
  "/session-tools.css": ["session-tools.css", "text/css; charset=utf-8"],
};
// 界面字体 Geist（和 OpenMausBot 一样用 @fontsource-variable 的可变字重版本，只发拉丁字符集，中文走系统字体）
const FONT_DIR = join(REPO, "node_modules", "@fontsource-variable");
const FONTS: Record<string, string> = {
  "/fonts/geist.woff2": join(FONT_DIR, "geist", "files", "geist-latin-wght-normal.woff2"),
  "/fonts/geist-mono.woff2": join(FONT_DIR, "geist-mono", "files", "geist-mono-latin-wght-normal.woff2"),
};

export interface ServerOptions {
  /** Langfuse trace 链接的前缀，例如 http://localhost:3200/project/komo/traces/ */
  traceBase?: string;
  webDir?: string;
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

export function komoServer(app: App, o: ServerOptions = {}, shared = new Conversations(app)): Server {
  const views = new Map<string, Conversations>();
  const webDir = o.webDir ?? WEB_DIR;
  const write = (res: ServerResponse, event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const server = createServer(async (req, res) => {
    const port = (server.address() as AddressInfo).port;
    if (!sameHost(req.headers.host, port)) return send(res, 403, { error: "bad host" });
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    // Each browser tab owns its navigation. Commands without a client ID retain the original API.
    const client = url.searchParams.get("client");
    if (client && !/^[a-zA-Z0-9-]{1,64}$/.test(client)) return send(res, 400, { error: "bad client" });
    const subscribing = req.method === "GET" && url.pathname === "/api/events";
    if (client && !subscribing && !views.has(client)) return send(res, 409, { error: "等待会话重新连接" });
    const conversations = client ? subscribing ? shared.fork() : views.get(client)! : shared;

    if (req.method === "GET") {
      const file = STATIC[url.pathname];
      if (file) {
        res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" });
        return res.end(readFileSync(join(webDir, file[0])));
      }
      const font = FONTS[url.pathname];
      if (font) {
        try {
          const body = readFileSync(font);
          res.writeHead(200, { "content-type": "font/woff2", "cache-control": "max-age=86400" });
          return res.end(body);
        } catch { return send(res, 404, { error: "font not installed" }); }
      }
      if (url.pathname === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        if (client) {
          views.set(client, conversations);
          const last = req.headers["last-event-id"];
          if (typeof last === "string") {
            try { conversations.openSession(last); } catch { /* Archived or expired draft. */ }
          }
        }
        const publish = () => {
          if (client) res.write(`id: ${conversations.selectedId}\n`);
          write(res, "snapshot", conversations.snapshot(o));
        };
        publish();
        const off = conversations.on((e) => {
          if (e.type === "state") publish();
          else write(res, "event", e);
        });
        const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
        req.on("close", () => {
          clearInterval(ping);
          off();
          if (client) {
            if (views.get(client) === conversations) views.delete(client);
            conversations.dispose();
          }
        });
        return;
      }
      if (url.pathname === "/api/state") return send(res, 200, conversations.snapshot(o));
      if (url.pathname === "/api/files") return send(res, 200, { files: listFiles(app.workspaceOf(app.session)) });
      if (url.pathname === "/api/file") {
        try {
          const f = readForPreview(app.workspaceOf(app.session), url.searchParams.get("path") ?? "");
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
      const sessionId = body.sessionId === undefined ? undefined : str(body.sessionId, "sessionId");
      switch (url.pathname) {
        case "/api/send": {
          const text = str(body.text, "text").trim();
          if (!text) throw new Error("text is empty");
          const receipt = conversations.send(text, sessionId, body.sendId === undefined ? undefined : str(body.sendId, "sendId"));
          return send(res, 200, { ok: true, ...receipt, queued: app.turns?.pending().length ?? 0 });
        }
        case "/api/send/cancel": conversations.cancelSend(str(body.sendId, "sendId"), sessionId); return send(res, 200, { ok: true });
        case "/api/turn/retry": conversations.retry(str(body.turnId, "turnId"), sessionId); return send(res, 200, { ok: true });
        case "/api/turn/review": conversations.review(str(body.turnId, "turnId"), sessionId); return send(res, 200, { ok: true });
        case "/api/approve": {
          const answer = str(body.answer, "answer") as Answer;
          if (!["y", "a", "n"].includes(answer)) throw new Error("answer must be y, a or n");
          const ok = conversations.approve(str(body.id, "id"), answer, sessionId);
          return send(res, ok ? 200 : 404, ok ? { ok } : { error: "这条确认已处理或不属于当前会话" });
        }
        case "/api/session/tools": app.setSessionTools(body.change, app.getSession(str(body.sessionId, "sessionId"))); return send(res, 200, { ok: true });
        case "/api/mode": conversations.setMode(str(body.mode, "mode") as Mode, sessionId); return send(res, 200, { ok: true });
        case "/api/engine": conversations.setEngine(body.engine, sessionId); return send(res, 200, { ok: true });
        case "/api/stop": return send(res, 200, { ok: true, stopped: conversations.stop(sessionId, body.turnId === undefined ? undefined : str(body.turnId, "turnId")) });
        case "/api/new": return send(res, 200, { ok: true, id: conversations.newSession() });
        case "/api/session": conversations.openSession(str(body.id, "id")); return send(res, 200, { ok: true });
        case "/api/task/cancel": app.cancelTask(str(body.id, "id")); return send(res, 200, { ok: true });
        default: return send(res, 404, { error: "not found" });
      }
    } catch (e) {
      return send(res, e instanceof SendConflict ? 409 : 400, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  server.on("close", () => shared.dispose());
  return server;
}
