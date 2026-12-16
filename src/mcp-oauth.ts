/**
 * 网址 MCP 服务的 OAuth 登录（Notion、Google 这类）：MCP SDK 走发现、动态注册、PKCE、换 token 和刷新，
 * 这里只管存东西和那一下浏览器跳转。
 *
 *   data/mcp-auth.json（0600）  { "<server url>": { client, tokens, verifier } }
 *   回调                        http://127.0.0.1:33418/callback，固定端口，让自己注册的 OAuth 应用（Google）回调地址不变
 *   没登录时                    连接抛 UnauthorizedError，McpManager 把服务标成「需要登录」，用户点「登录」才打开浏览器
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

export const CALLBACK_PORT = 33418;
export const REDIRECT_URL = `http://127.0.0.1:${CALLBACK_PORT}/callback`;

/** 自己注册的 OAuth 应用（Google 不支持动态注册）；没给就用动态注册 */
export interface OAuthSettings { clientId?: string; clientSecret?: string; scopes?: string[] }

interface Saved { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string }

export class FileOAuthProvider implements OAuthClientProvider {
  /** 打开浏览器的方式；false 表示只记下地址（启动时自动连接不弹浏览器） */
  interactive = false;
  pendingUrl?: URL;

  constructor(private readonly file: string, private readonly key: string, private readonly settings: OAuthSettings = {}) {}

  private all(): Record<string, Saved> { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) as Record<string, Saved> : {}; }
  private get saved(): Saved { return this.all()[this.key] ?? {}; }
  private patch(change: Partial<Saved>) {
    const all = this.all();
    all[this.key] = { ...all[this.key], ...change };
    writeFileSync(this.file, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  }

  get redirectUrl() { return REDIRECT_URL; }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "komo", redirect_uris: [REDIRECT_URL], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      token_endpoint_auth_method: this.settings.clientSecret ? "client_secret_post" : "none",
      ...(this.settings.scopes?.length && { scope: this.settings.scopes.join(" ") }),
    };
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.settings.clientId) return { client_id: this.settings.clientId, ...(this.settings.clientSecret && { client_secret: this.settings.clientSecret }) };
    return this.saved.client;
  }
  saveClientInformation(client: OAuthClientInformationMixed) { this.patch({ client }); }
  tokens() { return this.saved.tokens; }
  saveTokens(tokens: OAuthTokens) { this.patch({ tokens }); }
  saveCodeVerifier(verifier: string) { this.patch({ verifier }); }
  codeVerifier() {
    const v = this.saved.verifier;
    if (!v) throw new Error("no PKCE verifier saved");
    return v;
  }

  redirectToAuthorization(url: URL) {
    this.pendingUrl = url;
    if (this.interactive) openBrowser(url.toString());
  }

  signOut() { const all = this.all(); delete all[this.key]; writeFileSync(this.file, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 }); }
}

export function openBrowser(url: string) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  execFile(cmd as string, args as string[], () => {});
}

const escapeHtml = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 浏览器授权完回来看到的页面；error 来自地址栏，先转义 */
export function callbackPage(ok: boolean, error: string) {
  const mark = ok
    ? `<path d="M8 12.5l2.6 2.6L16 9.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="M9 9l6 6M15 9l-6 6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ok ? "已连接 · Komo" : "登录没有完成 · Komo"}</title><style>
:root{color-scheme:light dark;--bg:#f5f4f0;--card:#fffefb;--ink:#1b1b19;--ink2:#6b6a65;--edge:rgb(0 0 0/.07)}
@media (prefers-color-scheme:dark){:root{--bg:#1a1a18;--card:#232321;--ink:#ecebe6;--ink2:#a8a7a0;--edge:rgb(255 255 255/.08)}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI",sans-serif}
.card{width:min(380px,calc(100vw - 48px));padding:36px 32px 30px;border-radius:20px;background:var(--card);box-shadow:0 0 0 1px var(--edge),0 12px 40px rgb(0 0 0/.08);text-align:center}
.icon{width:56px;height:56px;margin:0 auto 18px;border-radius:50%;display:grid;place-items:center;background:${ok ? "radial-gradient(circle at 30% 20%,#ffc7a5,#e07a4f 60%,#c95f36)" : "radial-gradient(circle at 30% 20%,#f3a6a6,#d9534f 60%,#b8403c)"}}
h1{margin:0 0 6px;font-size:19px;font-weight:650;letter-spacing:.01em}p{margin:0;color:var(--ink2);font-size:14px}
.err{margin-top:14px;padding:8px 12px;border-radius:10px;background:rgb(217 83 79/.1);color:#c9453f;font-size:12.5px;word-break:break-word}
.brand{margin-top:26px;font-size:12px;color:var(--ink2);letter-spacing:.04em}</style></head><body><main class="card">
<div class="icon"><svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">${mark}</svg></div>
<h1>${ok ? "已连接到 Komo" : "登录没有完成"}</h1>
<p>${ok ? "可以关掉这个页面，回到 Komo 继续。" : "回到 Komo 再试一次。"}</p>
${ok ? "" : `<div class="err">${escapeHtml(error)}</div>`}
<div class="brand">Komo</div></main></body></html>`;
}

/** 等浏览器回到回调地址，拿到授权码；5 分钟没回来就放弃。cancel 关掉监听 */
export function waitForCode(timeoutMs = 5 * 60_000): { code: Promise<string>; cancel: () => void } {
  let cancel = () => {};
  const code = new Promise<string>((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", REDIRECT_URL);
      if (url.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const code = url.searchParams.get("code"), error = url.searchParams.get("error");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" }).end(callbackPage(!!code, error ?? "没有收到授权码"));
      finish(code ? () => resolve(code) : () => reject(new Error(`登录没有完成：${error ?? "没有授权码"}`)));
    });
    const timer = setTimeout(() => finish(() => reject(new Error("5 分钟内没有完成登录"))), timeoutMs);
    const finish = (then: () => void) => { clearTimeout(timer); server.close(); then(); };
    server.on("error", (e) => finish(() => reject(e)));
    server.listen(CALLBACK_PORT, "127.0.0.1");
    cancel = () => finish(() => reject(new Error("cancelled")));
  });
  code.catch(() => {});
  return { code, cancel };
}
