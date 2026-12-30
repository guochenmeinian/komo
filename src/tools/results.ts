import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { defineTool, MAX_TOOL_CHARS, type ToolDef } from "./tool.js";

// The model receives opaque handles, never paths. One instance per active turn.
// Keep private files outside the workspace exposed to file and shell tools.
export class ToolResults {
  private dir?: string;
  private files = new Map<string,string>();
  private bytes = 0;
  private closed = false;
  constructor(private root: string) {}

  wrap(tools: ToolDef[]): ToolDef[] {
    return tools.map(tool => ({ ...tool, run: async (args,ctx) => {
      const text = String(await tool.run(args,ctx));
      if (text.length <= MAX_TOOL_CHARS) return text;
      const size = Buffer.byteLength(text);
      let result_id: string | undefined;
      if (!this.closed && this.bytes + size <= 32*1024*1024 && this.files.size < 64) {
        try {
          if (!this.dir) {
            mkdirSync(this.root,{recursive:true,mode:0o700});
            this.dir = mkdtempSync(join(this.root,"turn-"));
          }
          const id=randomUUID(), path=join(this.dir,id);
          writeFileSync(path,text,{mode:0o600,flag:"wx"});
          this.files.set(id,path);
          this.bytes+=size;
          result_id=id;
        } catch { /* The tool may already have written something. Never retry it for a cache failure. */ }
      }
      const tail = tool.name==="bash";
      const preview = (n:number) => JSON.stringify({result_id, total_chars:text.length, truncated:true,
        notice:result_id ? "Use read_result or search_result this turn. Offsets are UTF-16." : "Cache unavailable or full. Narrow the request.",
        head:text.slice(0,tail ? n/2 : n), ...(tail && {tail:text.slice(-n/2)})});
      return fit(preview,12000);
    }}));
  }

  private read(id:string) {
    const path=this.files.get(id);
    if (!path || this.closed) throw Error("结果不存在或已过期，限原会话当前轮次读取");
    return readFileSync(path,"utf8");
  }

  tools() {
    const result_id=Type.String(), offset=Type.Optional(Type.Integer({minimum:0}));
    return [
      defineTool({ name:"read_result", risk:"read", description:"Read a cached tool result in this turn. Start at zero and follow next_offset until null.",
        parameters:Type.Object({result_id,offset,limit:Type.Optional(Type.Integer({minimum:1,maximum:12000}))}),
        run:({result_id,offset=0,limit=8000})=>{
          const text=this.read(result_id);
          return fit(n=>JSON.stringify({offset,text:text.slice(offset,offset+n),next_offset:offset+n<text.length?offset+n:null}),limit);
        }}),
      defineTool({ name:"search_result", risk:"read", description:"Find literal text in a cached tool result this turn. Returns matching offsets for read_result.",
        parameters:Type.Object({result_id,offset,query:Type.String({minLength:1,maxLength:500})}),
        run:({result_id,query,offset=0})=>{
          const text=this.read(result_id), matches:number[]=[];
          let pos=offset;
          while(matches.length<50 && (pos=text.indexOf(query,pos))>=0) { matches.push(pos); pos+=Math.max(1,query.length); }
          return JSON.stringify({matches,next_offset:matches.length===50?pos:null});
        }})
    ];
  }

  close() {
    this.closed=true;
    this.files.clear();
    if (this.dir) rmSync(this.dir,{recursive:true,force:true});
  }
}

// JSON escaping can expand text up to sixfold. Never cut a serialized object.
function fit(render:(n:number)=>string,n:number) {
  let text=render(n);
  while(text.length>MAX_TOOL_CHARS && n>1) text=render(n=Math.floor(n/2));
  return text;
}
