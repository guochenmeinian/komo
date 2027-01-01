/**
 * Pi 的联网工具。Codex 和 Claude Code 用各自自带的网页搜索（服务端执行）；Pi 走用户自己的模型接口，没有这个能力，
 * 所以 komo 自己接搜索 API。
 *
 *   web_search  使用已配置的搜索 key，或显式选择免密钥的 exa-mcp
 *   web_fetch   读一个公开网页，转成纯文本；不需要 key
 *
 * 安全：web_fetch 只认 http(s)，域名解析到本机、内网、链路本地的一律拒绝（agents 服务、Langfuse 这类本地接口都在 127.0.0.1），
 * 每次跳转都重新检查。
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "./tool.js";

const MAX_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 40_000;
const TIMEOUT_MS = 20_000;

export type SearchProvider = "tavily" | "brave" | "exa";

type SearchConfig = { provider: SearchProvider; key: string } | { provider: "exa-mcp" };

export function searchProvider(env: NodeJS.ProcessEnv = process.env): SearchConfig | undefined {
  const chosen = env.KOMO_SEARCH_PROVIDER;
  if (chosen === "exa-mcp") return { provider: chosen };
  const keys: Record<SearchProvider, string | undefined> = { tavily: env.TAVILY_API_KEY, brave: env.BRAVE_API_KEY, exa: env.EXA_API_KEY };
  if (chosen === "tavily" || chosen === "brave" || chosen === "exa") {
    if (keys[chosen]) return { provider: chosen, key: keys[chosen] };
  }
  for (const provider of ["tavily", "brave", "exa"] as const) if (keys[provider]) return { provider, key: keys[provider]! };
}

/** 只调用指定的搜索工具，不把远端服务器的其他工具挂给模型。 */
async function searchExaMcp(query: string, count: number, signal: AbortSignal): Promise<string> {
  const client = new Client({ name: "komo", version: "0.1.0" });
  const url = new URL("https://mcp.exa.ai/mcp?tools=web_search_exa");
  try {
    signal.throwIfAborted();
    await client.connect(new StreamableHTTPClientTransport(url), { signal });
    const result = await client.callTool({ name: "web_search_exa", arguments: { query, numResults: count } }, undefined, { signal });
    const parts = Array.isArray(result.content) ? result.content : [];
    const text = parts.flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n").trim();
    if (result.isError) throw new Error(`Exa MCP search failed: ${text.slice(0, 300)}`);
    return text.slice(0, MAX_TEXT) || "No results.";
  } finally {
    await client.close();
  }
}

interface Hit { title: string; url: string; snippet: string; date?: string }

async function search(provider: SearchProvider, key: string, query: string, count: number, signal: AbortSignal): Promise<Hit[]> {
  const json = async (res: Response) => {
    if (!res.ok) throw new Error(`${provider} search failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json() as Promise<any>;
  };
  switch (provider) {
    case "tavily": {
      const body = await json(await fetch("https://api.tavily.com/search", {
        method: "POST", signal, headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: count, search_depth: "basic" }),
      }));
      return (body.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: r.content, date: r.published_date }));
    }
    case "brave": {
      const url = new URL("https://api.search.brave.com/res/v1/web/search");
      url.searchParams.set("q", query);
      url.searchParams.set("count", String(count));
      const body = await json(await fetch(url, { signal, headers: { accept: "application/json", "x-subscription-token": key } }));
      return (body.web?.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: stripTags(r.description ?? ""), date: r.age }));
    }
    case "exa": {
      const body = await json(await fetch("https://api.exa.ai/search", {
        method: "POST", signal, headers: { "content-type": "application/json", "x-api-key": key },
        body: JSON.stringify({ query, numResults: count, contents: { highlights: true } }),
      }));
      return (body.results ?? []).map((r: any) => ({ title: r.title, url: r.url, snippet: (r.highlights ?? []).join(" … "), date: r.publishedDate }));
    }
  }
}

function privateAddress(address: string) {
  if (isIP(address) === 6) {
    const a = address.toLowerCase();
    if (a.startsWith("::ffff:")) return privateAddress(a.slice(7));
    return a === "::1" || a === "::" || a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe8") || a.startsWith("fe9") || a.startsWith("fea") || a.startsWith("feb");
  }
  const [a, b] = address.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

export async function assertPublicUrl(raw: string) {
  return (await resolvePublicUrl(raw)).url;
}

export async function resolvePublicUrl(raw: string) {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error(`not a URL: ${raw}`); }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("only http and https URLs can be fetched");
  if (url.username || url.password) throw new Error("URLs with credentials are not fetched");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (!addresses.length || addresses.some(privateAddress)) throw new Error(`${url.hostname} is a local or private address; only public pages can be fetched`);
  const address=addresses.find(ip=>isIP(ip)===4) ?? addresses[0];
  return {url,address:{address,family:isIP(address)}};
}

function stripTags(html: string) {
  return html.replace(/<[^>]+>/g, "").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
}

/** HTML 转成可读的纯文本：去掉脚本、样式、导航，块级元素换行，链接留下网址 */
export function htmlToText(html: string) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
  const body = html
    .replace(/<(head|script|style|noscript|svg|template|iframe|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<a\b[^>]*href="(https?:[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => `${stripTags(text).trim()} (${href})`)
    .replace(/<(h[1-6])\b[^>]*>/gi, "\n\n# ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|section|article|br|tr|table|ul|ol|pre|blockquote|h[1-6])\b[^>]*>/gi, "\n");
  const text = stripTags(body).replace(/[ \t\r\f\v]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
  return title ? `${stripTags(title)}\n\n${text}` : text;
}

async function fetchPage(raw: string, signal: AbortSignal) {
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { signal, redirect: "manual", headers: { "user-agent": "komo/0.1 (personal assistant)", accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = await assertPublicUrl(new URL(res.headers.get("location")!, url).toString());
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.hostname}`);
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/|json|xml/.test(type)) throw new Error(`${url} is ${type || "not text"}; only web pages and text can be read`);
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      chunks.push(value);
      if (size > MAX_BYTES) { await reader.cancel(); break; }
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    return { url: url.toString(), text: /html/.test(type) ? htmlToText(raw) : raw };
  }
  throw new Error("too many redirects");
}

const withTimeout = (signal?: AbortSignal) => AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);

export function webTools(env: NodeJS.ProcessEnv = process.env): ToolDef[] {
  const tools: ToolDef[] = [];
  const configured = searchProvider(env);
  if (configured) {
    tools.push(defineTool({
      name: "web_search",
      risk: "read",
      description: "Search the web. Returns titles, URLs, dates and snippets; open a result with web_fetch for its full text. Use it for anything recent or outside your knowledge, and cite the URLs you used.",
      parameters: Type.Object({
        query: Type.String(),
        count: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, description: "Results, default 5" })),
      }),
      run: async ({ query, count = 5 }, ctx) => {
        const signal = withTimeout(ctx.signal);
        if (configured.provider === "exa-mcp") return searchExaMcp(query, count, signal);
        const hits = await search(configured.provider, configured.key, query, count, signal);
        if (!hits.length) return "No results.";
        return hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}${h.date ? `\n   ${h.date}` : ""}\n   ${(h.snippet ?? "").replace(/\s+/g, " ").slice(0, 500)}`).join("\n");
      },
    }));
  }
  tools.push(defineTool({
    name: "web_fetch",
    risk: "read",
    description: "Read a public web page or text URL as plain text (links kept as URLs). Long pages are cut; pass offset to read further.",
    parameters: Type.Object({
      url: Type.String(),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "Character offset into the page text" })),
    }),
    run: async ({ url, offset }, ctx) => {
      const page = await fetchPage(url, withTimeout(ctx.signal));
      const start = offset ?? 0;
      const part = page.text.slice(start, start + MAX_TEXT);
      const more = start + part.length < page.text.length ? `\n\n… ${page.text.length - start - part.length} more characters; call again with offset ${start + part.length}` : "";
      return `${page.url}\n\n${part}${more}`;
    },
  }));
  return tools.map((tool) => ({ ...tool, source: "web" }));
}
