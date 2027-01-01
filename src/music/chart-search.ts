import { setTimeout as delay } from "node:timers/promises";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "../tools/tool.js";

class TransientError extends Error {}

type Hit = { title:string; url:string };
const forum = "https://forums.irealpro.com";
function threads(html:string):Hit[] {
  const hits = new Map<string,Hit>();
  for (const [,path,label] of html.matchAll(/<a\b[^>]*\bhref="(\/threads\/[^"?#/]+\.\d+\/)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = label.replace(/<[^>]+>/g,"").replace(/&#039;|&#39;/g,"'").replace(/&amp;/g,"&").trim();
    if (title) hits.set(path,{title:title.slice(0,160),url:forum+path});
  }
  if (!hits.size && !/No results found|No results were found/i.test(html)) throw Error("unknown forum response");
  return [...hits.values()];
}

export async function searchCharts(title:string,signal?:AbortSignal,send=fetch) {
  const query = title.trim();
  if (!query) throw Error("请指定曲名");
  const searchUrl = forum+"/search/search?keywords="+encodeURIComponent(query)+"&c%5Btitle_only%5D=1";
  async function lookup(attempt:number):Promise<Hit[]> {
    const timeout = AbortSignal.timeout(6000);
    const options = {redirect:"manual" as const, signal:signal ? AbortSignal.any([timeout,signal]) : timeout};
    let url = searchUrl;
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
      if ([301,302,303,307,308].includes(res.status)) {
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
      return threads(body);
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
    return {searchUrl,status:hits.length?"found":"empty",matches:hits.slice(0,8)};
  } catch {
    signal?.throwIfAborted();
    return {searchUrl,status:"unavailable",matches:[]};
  }
}

export const chartSearch = defineTool({
  name:"chart_search",risk:"read",
  description:"Search public iReal Pro forum thread titles by song title. Returns only candidate links.",
  parameters:Type.Object({title:Type.String({minLength:1,maxLength:120})}),
  run:async ({title},ctx)=>JSON.stringify(await searchCharts(title,ctx.signal))
});
