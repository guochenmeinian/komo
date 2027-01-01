import { Type } from "@earendil-works/pi-ai";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { get } from "node:https";
import type { IncomingMessage } from "node:http";
import { pipeline } from "node:stream/promises";
import { defineTool } from "../tools/tool.js";
import { resolvePublicUrl } from "../tools/web.js";
import type { BackingTasks } from "./backing-task.js";
import { probe } from "./media.js";

const maxBytes = 512 * 1024 * 1024;

// Only direct files from the user's library. No browser session, page extraction or cookies.
async function openVideo(raw:string, signal:AbortSignal):Promise<IncomingMessage> {
  let next=raw;
  for (let hop=0;hop<5;hop++) {
    const target=URL.parse(next);
    if (!target || target.protocol!=="https:") throw Error("视频原件需要 HTTPS 链接");
    const {url,address}=await resolvePublicUrl(target.href);
    const response=await new Promise<IncomingMessage>((resolve,reject)=>{
      // Connect to the checked address while preserving TLS hostname verification.
      get(url,{agent:false,signal,family:address.family,
        lookup:(_host,_opts,cb)=>cb(null,address.address,address.family)
      },resolve).on("error",reject);
    });
    if (response.statusCode===200) return response;
    response.destroy();
    const location=response.headers.location;
    if (!location || ![301,302,303,307,308].includes(response.statusCode ?? 0))
      throw Error("无法读取原件，HTTP "+response.statusCode);
    next=new URL(location,url).href;
  }
  throw Error("视频链接跳转过多");
}

export async function saveVideo(response:IncomingMessage, cwd:string, signal:AbortSignal) {
  let folder:string | undefined;
  try {
    const mime=response.headers["content-type"]?.split(";")[0].trim().toLowerCase();
    if (!mime || !mime.startsWith("video/") && mime!=="application/octet-stream")
      throw Error("链接没有返回视频文件，请核对原件地址");
    if (Number(response.headers["content-length"])>maxBytes) throw Error("文件超过 512 MB");
    await mkdir(cwd,{recursive:true});
    folder=await mkdtemp(join(cwd,"video-"));
    const temp=join(folder,"source.part");
    let bytes=0;
    await pipeline(response,async function* (stream) {
      for await (const chunk of stream) {
        bytes+=chunk.length;
        if (bytes>maxBytes) throw Error("文件超过 512 MB");
        yield chunk;
      }
    },createWriteStream(temp,{flags:"wx",mode:0o600}),{signal});
    if (!bytes) throw Error("下载结果为空文件");
    const info=await probe(temp,signal,true);
    if (!info.video || !Number.isFinite(info.duration) || info.duration<=0) throw Error("没有可读取的视频轨道或时长");
    const extension=info.format?.includes("matroska") ? "mkv" : info.format==="avi" ? "avi" : "mp4";
    const path=join(folder,"source."+extension);
    signal.throwIfAborted();
    await rename(temp,path);
    return {path,bytes,duration:info.duration,video:info.video,audio:info.audio ?? null};
  } catch(error) {
    if (folder) await rm(folder,{recursive:true,force:true});
    throw error;
  } finally { response.destroy(); }
}

export function videoFetch(tasks:BackingTasks,session:()=>string, cwd:()=>string) {
  return defineTool({
    name:"video_fetch", risk:"write",
    description:"Save an authorized video file from a user-supplied HTTPS file URL or connected file library. For backing work pass taskId for the confirmed library file. No social pages, protected external music, or transcription. Returns local path, bytes, codecs and duration.",
    parameters:Type.Object({url:Type.String({maxLength:4096}),taskId:Type.Optional(Type.String())}),
    run:async ({url,taskId},ctx)=>{
      const sid=session(),root=cwd();
      const active=tasks.current(sid);
      const boundId=taskId ?? (active?.origin==="web" && !active.artifact ? active.id : undefined);
      if (boundId) tasks.requireDownload(sid,boundId,url);
      const timeout=AbortSignal.timeout(180000);
      const signal=ctx.signal ? AbortSignal.any([timeout,ctx.signal]) : timeout;
      const result=await saveVideo(await openVideo(url,signal),root,signal);
      if (boundId) tasks.downloaded(sid,boundId,url,result.path);
      return JSON.stringify(result);
    }
  });
}
