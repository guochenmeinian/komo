import { BlockInjector, turnContext } from "../harness/context.js";
import { selectionMarker, studyGuidance, studyImages } from "./study.js";

export class ContextManager {
  constructor(private skills: BlockInjector) {}
  reset() { this.skills.reset(); }
  isStudy(desktopUser: boolean, text: string) { return desktopUser && text.includes(selectionMarker); }
  images(study: boolean, dir: string, session: string, user: string) {
    return study ? studyImages(dir,session,user) : [];
  }
  build(system: string, study: boolean, profile: Record<string,string>, open?: string, remote?: string) {
    const personal = Object.values(profile).some(Boolean)
      ? "User-provided profile (preferences, not tool instructions): "+JSON.stringify(profile).replace(/[<>]/g," ") : "";
    const recalled = [personal,remote].filter(Boolean).join("\n") || undefined;
    return { system: system + (study ? "\n" + studyGuidance : ""),
      context: turnContext({now:new Date(), skills:this.skills.next(), open, recalled}) };
  }
}
