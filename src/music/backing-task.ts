import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "../tools/tool.js";
import { youtubeUrl } from "./media.js";
import { barOf, barStart, lastBar } from "./score.js";
import type { Song, Studio } from "./studio.js";

export type DeskRequest = (session: string, action: "library" | "score" | "create",
  args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;

const chooseSource = "先问用户想用自己的文件、本地曲库，还是上网查找版本，等回答后再继续。";
const chooseVersion = "向用户展示候选标题和可点击链接，说明能否取得文件，问这个版本可以吗，然后停下等回答。";
type Candidate = { url:string; confirmed:boolean; access:"reference" | "library" };

function candidateUrl(link:string, videoOnly:boolean) {
  const video = youtubeUrl(link);
  if (video) return video;
  if (videoOnly) throw Error("请指定单个 YouTube 视频链接");
  const url = URL.parse(link);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname === "/" && !url.search)
    throw Error("请提供具体条目的 HTTPS 链接");
  return url.href;
}

type Task = {
  id: string;
  title: string;
  phase: "working" | "waiting" | "review" | "done" | "cancelled";
  goal?: string;
  source?: string;
  waitingFor?: string;
  origin?: "local" | "web" | "provided";
  candidate?: Candidate;
  acquired?: string;
  local?: { recordings: number; charts: number | null };
  artifact?: { title: string; bars: number; file?: string };
};

const active = (task?: Task) => task && task.phase !== "done" && task.phase !== "cancelled";
const short = Type.Optional(Type.String({minLength:1,maxLength:120}));

// Persist references and user constraints. Studio and the sheet editor own the actual artifacts.
export class BackingTasks {
  constructor(private dir: string, private studio: Studio) {}

  private file(session: string) {
    if (!/^[a-zA-Z0-9_-]+$/.test(session)) throw Error("无效的会话编号");
    return join(this.dir, session + ".json");
  }

  get(session: string): Task | undefined {
    try {
      const task: Task & {video?:{url:string;confirmed:boolean}} = JSON.parse(readFileSync(this.file(session), "utf8"));
      // Older sessions stored a YouTube reference or a free-text request to upload.
      if (active(task) && !task.origin && !task.artifact) {
        if (task.video) {
          task.origin="web";
          task.candidate={...task.video,access:"reference"};
          task.waitingFor=task.video.confirmed ? "版本已确认，请核对授权曲库或用户提供的材料。" : chooseVersion;
          delete task.video;
        } else if (task.phase==="waiting") {
          task.waitingFor=chooseSource;
        }
      }
      return task;
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  current(session: string) {
    const task = this.get(session);
    return active(task) ? task : undefined;
  }

  private save(session: string, task: Task) {
    const path = this.file(session);
    mkdirSync(this.dir, { recursive:true, mode:0o700 });
    writeFileSync(path+".tmp", JSON.stringify(task), {mode:0o600});
    renameSync(path+".tmp", path);
    return task;
  }

  require(session: string, id: string | undefined) {
    const task = this.current(session);
    if (!task || task.id !== id) throw Error("请用 backing_task status 确认当前任务");
    return task;
  }

  requireDownload(session:string,id:string,url:string) {
    const task=this.require(session,id);
    const candidate=task.candidate;
    if (task.artifact || !candidate?.confirmed || candidate.access!=="library" || candidate.url!==candidateUrl(url,false))
      throw Error("请先确认当前授权文件库的原件链接");
    return task;
  }

  downloaded(session:string,id:string,url:string,path:string) {
    const task=this.requireDownload(session,id,url);
    this.save(session,{...task,acquired:path,phase:"working",waitingFor:undefined});
  }

  requireReady(session:string, id:string) {
    const task=this.require(session,id);
    if (task.artifact) return task;
    if (!task.origin) throw Error(chooseSource);
    if (task.origin==="web") {
      if (!task.candidate?.confirmed) throw Error(chooseVersion);
      if (!task.acquired) throw Error("请先取得已确认版本的可读文件，用 acquired 记录素材来源。");
    }
    return task;
  }

  created(session: string, id: string, result: string) {
    const task = this.requireReady(session, id);
    const {saved,totalBars,file} = JSON.parse(result);
    if (!saved || !Number.isInteger(totalBars) || totalBars < 1) throw Error("未能确认已保存的谱面");
    this.save(session, {...task, phase:"review", waitingFor:undefined,
      artifact:{title:saved, bars:totalBars, file}});
  }

  tools(session: () => string, request: DeskRequest) {
    return [
      defineTool({
        name:"backing_task",
        description:"One backing chart per task. start with title and goal. Omit origin when undecided and ask the user which source to use. choose records their choice. For web search propose a specific url, show the link and stop. Only confirm after the user accepts that exact link. library means an accessible authorized connected file, public listings are reference only. video_fetch records a confirmed library file automatically. For connector exports use acquired with source=file name or library id. If the user supplies their own material choose provided instead. Use status to resume, finish after checking the active chart.",
        risk: a => a.action==="status" ? "read" : "write",
        parameters:Type.Object({
          action:Type.String({enum:["start","status","choose","update","propose","confirm","acquired","wait","finish","cancel"]}),
          id:short, title:short, source:short, videoUrl:Type.Optional(Type.String({maxLength:512})),
          origin:Type.Optional(Type.Union([Type.Literal("local"),Type.Literal("web"),Type.Literal("provided")])),
          url:Type.Optional(Type.String({maxLength:4096})),
          access:Type.Optional(Type.Union([Type.Literal("reference"),Type.Literal("library")])),
          goal:Type.Optional(Type.String({minLength:1,maxLength:300})), waitingFor:short
        }),
        run:async (args,ctx) => {
          const sid = session();
          if (args.action==="status") return JSON.stringify(this.get(sid) ?? null);
          if (args.action==="start" || args.action==="choose") {
            const existing = this.current(sid);
            if (args.action==="start" && existing) return JSON.stringify({task:existing,notice:"已有任务，继续当前任务或先取消。没有再次搜索。"});
            const title = args.title?.trim();
            if (args.action==="start" && !title) throw Error("请给出曲名或练习名称");
            const task:Task = args.action==="choose" ? this.require(sid,args.id)
              : {id:randomUUID(),title:title!,goal:args.goal,phase:"working"};
            if (task.artifact) throw Error("已有谱面，请先核对当前版本");
            if (args.action==="choose" && !args.origin) throw Error(chooseSource);
            task.origin=args.origin;
            task.source=args.source;
            delete task.candidate;
            delete task.acquired;
            task.waitingFor=!args.origin ? chooseSource : args.origin==="provided" && !args.source ? "等待用户提供文件或和弦。" : undefined;
            task.phase=task.waitingFor ? "waiting" : "working";
            this.save(sid,task);
            if (task.origin!=="local") return JSON.stringify({task});
            const recordings = this.studio.list().filter(s=>s.sourceKind==="file" &&
              s.title.toLowerCase().includes(task.title.toLowerCase())).map(({id,title})=>({id,title}));
            let library: {count:number;matches:unknown[]} | undefined;
            try { library = JSON.parse(await request(sid,"library",{query:task.title},ctx.signal)); }
            catch { ctx.signal?.throwIfAborted(); }
            const next = this.require(sid,task.id);
            if (next.origin!=="local") throw Error("素材来源已切换，请重新查看任务");
            next.local = {recordings:recordings.length,charts:library?.count ?? null};
            return JSON.stringify({task:this.save(sid,next),recordings:recordings.slice(0,8),
              matches:library?.matches ?? [],libraryAvailable:!!library});
          }
          const task = this.require(sid,args.id);
          if (args.action==="propose" || args.action==="confirm") {
            if (task.artifact) throw Error("已有谱面，请先核对当前版本");
            if (task.origin!=="web") throw Error("先确认用户选择了联网查找，再用 choose 设置 origin=web");
            const link=args.url ?? args.videoUrl;
            if (args.action==="propose") {
              const url=candidateUrl(link ?? "",!!args.videoUrl);
              delete task.acquired;
              task.candidate={url,confirmed:false,access:args.access ?? "reference"};
              task.source=args.source;
              task.waitingFor=chooseVersion;
              task.phase="waiting";
            } else {
              if (!task.candidate || !link || candidateUrl(link,!!args.videoUrl)!==task.candidate.url) throw Error("请传入用户刚确认的候选链接");
              task.candidate.confirmed=true;
              const available=task.candidate.access==="library";
              task.phase=available ? "working" : "waiting";
              task.waitingFor=available ? undefined : "版本已选定，核对授权曲库或用户提供的材料。";
            }
            return JSON.stringify(this.save(sid,task));
          }
          if (args.action==="acquired") {
            if (task.artifact || !task.candidate?.confirmed || task.candidate.access!=="library")
              throw Error("请先确认可读取的授权曲库文件，参考链接不能作为已下载的文件。");
            const acquired=args.source?.trim();
            if (!acquired || /^https?:/i.test(acquired)) throw Error("请记录已读取的文件名或曲库编号");
            return JSON.stringify(this.save(sid,{...task,acquired,phase:"working",waitingFor:undefined}));
          }
          if (args.action!=="cancel" && !task.artifact) {
            if (!task.origin) throw Error(chooseSource);
            if (task.candidate && !task.candidate.confirmed) throw Error(chooseVersion);
          }
          if (args.action==="cancel") task.phase="cancelled";
          else if (args.action==="finish") {
            this.requireReady(sid,task.id);
            const expected = task.artifact?.title ?? args.title ?? task.title;
            const chart = JSON.parse(await request(sid,"score",{detail:"overview"},ctx.signal));
            this.require(sid,task.id);
            if (!chart.revision || !chart.totalBars || ![chart.title,chart.source].includes(expected)
                || (task.artifact && task.artifact.bars!==chart.totalBars)
                || (task.artifact?.file && task.artifact.file!==chart.file)) {
              throw Error("当前打开的和弦谱与任务不匹配，请打开目标谱并核对小节数");
            }
            task.artifact ??= {title:expected,bars:chart.totalBars};
            task.phase="done";
          } else {
            if (args.action==="wait" && !args.waitingFor?.trim()) throw Error("请说明还需要什么");
            if (args.goal) task.goal=args.goal;
            if (args.source) task.source=args.source;
            task.phase=args.action==="wait" ? "waiting" : task.artifact ? "review" : "working";
          }
          task.waitingFor=task.phase==="waiting" ? args.waitingFor : undefined;
          return JSON.stringify(this.save(sid,task));
        }
      }),
      defineTool({
        name:"score_to_chart", risk:"write",
        description:"Convert completed harmony from a user-imported local recording to an editable MusicXML chart. No TAB needed. Use song id, optional inclusive written bars, key override and backing taskId. Verify the opened chart.",
        parameters:Type.Object({song:Type.String(),taskId:short,title:short,key:short,
          from:Type.Optional(Type.Integer({minimum:1})),to:Type.Optional(Type.Integer({minimum:1}))}),
        run:async (args,ctx)=>{
          const sid=session();
          if (args.taskId) this.requireReady(sid,args.taskId);
          const song=this.studio.get(args.song);
          if (!song || song.source.kind!=="file") throw Error("请选择导入的本地录音或视频");
          const chart=recordingChart(song,args);
          const result=await request(sid,"create",chart,ctx.signal);
          if (args.taskId) this.created(sid,args.taskId,result);
          return result;
        }
      })
    ];
  }
}

export function recordingChart(song:Song, options:{from?:number;to?:number;title?:string;key?:string}) {
  const score=song.score;
  if (!score?.chords.length || song.chords.state!=="done") throw Error("还没有可用的和弦，请检查识别进度");
  const from=options.from ?? 1, to=options.to ?? lastBar(score);
  if (from<1 || from>to || to>lastBar(score) || to-from>=400) throw Error("请选择有效的 1–400 个小节");
  const key=options.key || score.key;
  if (!key) throw Error("调性未确认，请提供 key");
  const bars=Array.from({length:to-from+1},()=>new Map<number,string>());
  let held="";
  for (const chord of score.chords) {
    const bar=barOf(score,chord.beat);
    if (bar<from) {held=chord.name;continue;}
    if (bar>to) break;
    const beat=Math.round((chord.beat-barStart(score,bar))*24)/24+1;
    if (beat>=score.beatsPerBar+1 || bars[bar-from].has(beat)) throw Error("和弦拍位重叠，请先核对第 "+bar+" 小节");
    bars[bar-from].set(beat,chord.name);
  }
  if (!bars[0].has(1) && held) bars[0].set(1,held);
  if (!bars.some(b=>b.size)) throw Error("选区内没有可用和弦");
  const written=bars.map(b=>[...b].sort(([a],[c])=>a-c).map(([beat,name])=>beat+":"+name).join(" ") || "-");
  return {title:options.title || song.title,key,meter:score.beatsPerBar+"/4",bpm:Math.round(score.bpm),
    sections:[{name:"A",bars:written}]};
}
