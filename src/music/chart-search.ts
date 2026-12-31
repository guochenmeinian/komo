import { setTimeout as delay } from "node:timers/promises";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "../tools/tool.js";

class TransientError extends Error {}

type Hit = { title:string; artist?:string; url:string };
const forum = "https://forums.irealpro.com";
const site = "https://www.91pu.com.tw";

function songs(body:string):Hit[] {
  const {list} = JSON.parse(body);
  if (!Array.isArray(list)) throw Error("invalid catalog");
  const hits:Hit[] = [];
  for (const row of list) {
    if (typeof row?.title !== "string" || !/^[a-f0-9-]{36}$/i.test(row.id)) continue;
    const artist = Array.isArray(row.singers) ? row.singers.map((s:{name:string})=>s.name).join("、") : "";
    hits.push({title:row.title.slice(0,120),artist:artist.slice(0,120),url:site+"/sheet/song/"+row.id});
  }
  if (list.length && !hits.length) throw Error("unknown catalog format");
  return hits;
}

function threads(html:string):Hit[] {
  const hits = new Map<string,Hit>();
  for (const [,path,label] of html.matchAll(/<a\b[^>]*\bhref="(\/threads\/[^"?#/]+\.\d+\/)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = label.replace(/<[^>]+>/g,"").replace(/&#039;|&#39;/g,"'").replace(/&amp;/g,"&").trim();
    if (title) hits.set(path,{title:title.slice(0,160),url:forum+path});
  }
  if (!hits.size && !/No results found|No results were found/i.test(html)) throw Error("unknown forum response");
  return [...hits.values()];
}

export async function searchCharts(provider:string,title:string,signal?:AbortSignal,send=fetch) {
  const query = title.trim();
  if (!query || !["91pu","ireal"].includes(provider)) throw Error("请指定曲名和目录");
  const pop = provider==="91pu";
  const q = encodeURIComponent(query);
  const searchUrl = pop ? site+"/search?q="+q : forum+"/search/search?keywords="+q+"&c%5Btitle_only%5D=1";
  const endpoint = pop ? "https://api.91pu.com.tw/api/search/search?keyword="+q+"&searchType=song" : searchUrl;
  async function lookup(attempt:number):Promise<Hit[]> {
    const timeout = AbortSignal.timeout(6000);
    const options = {redirect:"manual" as const, signal:signal ? AbortSignal.any([timeout,signal]) : timeout};
    let url = endpoint;
    const request = async () => {
      const response = await send(url,options).catch(error=>{
        if (error instanceof TypeError) throw new TransientError();
        throw error;
      });
      if ([408,500,502,503,504].includes(response.status) && !response.headers.has("retry-after")) {
        await response.body?.cancel();
        throw new TransientError();
      }
      return response;
    };
    try {
      let res = await request();
      if (!pop && [301,302,303,307,308].includes(res.status)) {
        const next = new URL(res.headers.get("location") || "",url);
        if (next.origin!==forum || !/^\/search\/\d+\/$/.test(next.pathname)) throw Error("unexpected redirect");
        url=next.href;
        res=await request();
      }
      if (!res.ok || !res.body) throw Error("catalog unavailable");
      const chunks:Uint8Array[]=[];
      let size=0;
      for await (const chunk of res.body) {
        size+=chunk.length;
        if (size>1024*1024) throw Error("response too large");
        chunks.push(chunk);
      }
      const body=Buffer.concat(chunks).toString();
      return pop ? songs(body) : threads(body);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt || !(error instanceof TransientError || timeout.aborted)) throw error;
      await delay(250,undefined,{signal});
      return lookup(1);
    }
  }
  try {
    const hits=await lookup(0);
    hits.sort((a,b)=>Number(b.title===query)-Number(a.title===query));
    return {provider,searchUrl,status:hits.length?"found":"empty",matches:hits.slice(0,8)};
  } catch {
    signal?.throwIfAborted();
    return {provider,searchUrl,status:"unavailable",matches:[]};
  }
}

export const chartSearch = defineTool({
  name:"chart_search",risk:"read",
  description:"Search public catalog metadata by song title. One call queries one catalog (91pu listings or ireal forum titles). Returns candidate links only, never playable charts. Send only the public song title.",
  parameters:Type.Object({provider:Type.String({enum:["91pu","ireal"]}),title:Type.String({minLength:1,maxLength:120})}),
  run:async ({provider,title},ctx)=>JSON.stringify(await searchCharts(provider,title,ctx.signal))
});
