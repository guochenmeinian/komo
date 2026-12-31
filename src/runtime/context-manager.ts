import { BlockInjector, turnContext, type TurnContextInput } from "../harness/context.js";
import { selectionMarker, studyGuidance, studyImages } from "./study.js";

type Projection = Pick<TurnContextInput,"chart"|"pdf"> & { modelText?: string; material?: boolean };

// Keep the original selection for replay and UI. Move only active state to the model's workspace.
function project(user:string): Projection {
  const start=user.indexOf(selectionMarker);
  if(start<0 || user.lastIndexOf(selectionMarker)!==start) return {};
  const end=user.indexOf("\n\n[attached files]\n",start);
  let refs;
  try { refs=JSON.parse(user.slice(start+selectionMarker.length,end<0?undefined:end)); }
  catch { return {}; }
  if(!Array.isArray(refs)) return {};
  const result:Projection={};
  const keep=[];
  for(const ref of refs) {
    if(ref?.kind==="chart" && typeof ref.chart?.revision==="string" && !result.chart) {
      const {title,key,bpm,style,revision,active,preferred,totalBars}=ref.chart;
      result.chart={title,key,bpm,style,selection:ref.range,revision,active,preferred,totalBars};
      if(ref.excerpt || ref.image) keep.push({kind:"chart",excerpt:ref.excerpt,image:ref.image});
    } else if(ref?.kind==="pdf" && ref.active && !ref.image && !ref.excerpt && !result.pdf) {
      result.pdf={source:ref.source,page:ref.page,pages:ref.pages};
    } else keep.push(ref);
  }
  if(result.pdf || result.chart) {
    result.modelText=user.slice(0,start)+(keep.length?selectionMarker+JSON.stringify(keep):"")+(end<0?"":user.slice(end));
  }
  result.material=keep.some(r=>r?.image || (r?.kind!=="chart" && r?.excerpt));
  return result;
}

export class ContextManager {
  constructor(private skills: BlockInjector) {}
  reset() { this.skills.reset(); }
  isStudy(desktopUser: boolean, text: string) {
    return desktopUser && text.includes(selectionMarker);
  }
  images(study: boolean, dir: string, session: string, user: string) {
    return study ? studyImages(dir,session,user) : [];
  }
  build(system: string, study: boolean, profile: Record<string,string>, open?: string | Record<string, unknown>, remote?: string, notes?: string, user="", backingTask?:Record<string,unknown>) {
    const {chart,pdf,modelText,material}=study ? project(user) : {};
    return { system: system + (material ? "\n" + studyGuidance : ""),
      modelText, context: turnContext({now:new Date(), skills:this.skills.next(), notes, open, chart, pdf, backingTask, profile, recalled:remote}) };
  }
}
