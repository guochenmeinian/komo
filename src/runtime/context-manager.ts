import { BlockInjector, turnContext } from "../harness/context.js";
import { selectionMarker, studyGuidance, studyImages } from "./study.js";

// Only use chart metadata that accompanied this request, never another tab.
function chartReference(user:string) {
  const payload=user.split(selectionMarker)[1]?.split("\n\n[attached files]")[0];
  if (!payload) return;
  try {
    const refs=JSON.parse(payload);
    if (!Array.isArray(refs)) return;
    const ref=refs.find(r=>r?.kind==="chart" && typeof r.chart?.revision==="string");
    if (!ref) return;
    const {title,key,bpm,style,revision,active,preferred,versions}=ref.chart;
    return {title,key,bpm,style,selection:ref.range,revision,active,preferred,versions};
  } catch { return; }
}

export class ContextManager {
  constructor(private skills: BlockInjector) {}
  reset() { this.skills.reset(); }
  isStudy(desktopUser: boolean, text: string) {
    if (!desktopUser || !text.includes(selectionMarker)) return false;
    try {
      const refs = JSON.parse(text.split(selectionMarker)[1].split("\n\n[attached files]")[0]);
      return !Array.isArray(refs) || refs.some(r => r?.kind !== "note" || !r.active || r.excerpt || r.image);
    } catch { return true; }
  }
  images(study: boolean, dir: string, session: string, user: string) {
    return study ? studyImages(dir,session,user) : [];
  }
  build(system: string, study: boolean, profile: Record<string,string>, open?: string | Record<string, unknown>, remote?: string, notes?: string, user="") {
    return { system: system + (study ? "\n" + studyGuidance : ""),
      context: turnContext({now:new Date(), skills:this.skills.next(), notes, open, chart:study ? chartReference(user) : undefined, profile, recalled:remote}) };
  }
}
