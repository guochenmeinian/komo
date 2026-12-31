import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "../tools/tool.js";
import { barOf, barStart, lastBar } from "./score.js";
import type { Song, Studio } from "./studio.js";

export type DeskRequest = (session: string, action: "library" | "score" | "create",
  args: Record<string, unknown>, signal?: AbortSignal) => Promise<string>;

type Task = {
  id: string;
  title: string;
  phase: "working" | "waiting" | "review" | "done" | "cancelled";
  goal?: string;
  source?: string;
  waitingFor?: string;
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
    try { return JSON.parse(readFileSync(this.file(session), "utf8")); }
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

  created(session: string, id: string, result: string) {
    const task = this.require(session, id);
    const {saved,totalBars,file} = JSON.parse(result);
    if (!saved || !Number.isInteger(totalBars) || totalBars < 1) throw Error("未能确认已保存的谱面");
    this.save(session, {...task, phase:"review", waitingFor:undefined,
      artifact:{title:saved, bars:totalBars, file}});
  }

  tools(session: () => string, request: DeskRequest) {
    return [
      defineTool({
        name:"backing_task",
        description:"One playable backing chart per task. Read create-backing. start with title, goal and optional source. Without a source, start checks local recordings and iReal once. status reads the checkpoint. For update/wait/cancel/finish pass id. finish checks the active chart against the saved artifact or an explicitly chosen existing title.",
        risk: a => a.action==="status" ? "read" : "write",
        parameters:Type.Object({
          action:Type.String({enum:["start","status","update","wait","finish","cancel"]}),
          id:short, title:short, source:short,
          goal:Type.Optional(Type.String({minLength:1,maxLength:300})), waitingFor:short
        }),
        run:async (args,ctx) => {
          const sid = session();
          if (args.action==="status") return JSON.stringify(this.get(sid) ?? null);
          if (args.action==="start") {
            const existing = this.current(sid);
            if (existing) return JSON.stringify({task:existing,notice:"已有任务，继续当前任务或先取消。没有再次搜索。"});
            const title = args.title?.trim();
            if (!title) throw Error("请给出曲名或练习名称");
            const task = this.save(sid,{id:randomUUID(),title,goal:args.goal,source:args.source,phase:"working"});
            if (task.source) return JSON.stringify({task});
            const recordings = this.studio.list().filter(s=>s.sourceKind==="file" &&
              s.title.toLowerCase().includes(title.toLowerCase())).map(({id,title})=>({id,title}));
            let library: {count:number;matches:unknown[]} | undefined;
            try { library = JSON.parse(await request(sid,"library",{query:title},ctx.signal)); }
            catch { ctx.signal?.throwIfAborted(); }
            const next = this.require(sid,task.id);
            next.local = {recordings:recordings.length,charts:library?.count ?? null};
            return JSON.stringify({task:this.save(sid,next),recordings:recordings.slice(0,8),
              matches:library?.matches ?? [],libraryAvailable:!!library});
          }
          const task = this.require(sid,args.id);
          if (args.action==="cancel") task.phase="cancelled";
          else if (args.action==="finish") {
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
          if (args.taskId) this.require(sid,args.taskId);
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
