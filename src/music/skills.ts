/** 随应用提供的音乐技能，正文在 skills/<名字>/SKILL.md。第一次启动时放进技能库，之后和别的技能一样能改能删，删了不会再放回来。 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Skills } from "../memory/skills.js";
import { REPO } from "../shared/paths.js";

/** 以前随应用提供、现在不要的。用户没改过才收走，收走的在 .trash 里 */
const RETIRED = ["chart-practice", "practise-song", "check-tab", "read-score", "video-context", "practice-view", "write-solo", "create-backing", "interactive-arrangement", "score-to-chart"];
/** 以前各版的指纹：对得上说明用户没改过，可以换成新版或收走。改 skills/ 里的正文时，把旧版的指纹加进来 */
const original = new Set(["6132ab5da252233d","d173f86aa9eb97d8","af6204d5073c5181","f38b3b6130871e2f","5d86ddd4a819a07e","3915cdb7e6df80ec","49953553281c35d8","ae0e6dc3232a244e","b8e4860a77c04386","30db58cc8b468d53","a20c15c0dc3c2874","dc51c187a024efce","8334e59032387eb3","7192fdb0d58d4c2c","ed738e4be0a56565","f9c6fd8a6e113f9f","09b217e18bec90d8","d17b054971ec0a6e","e767fdc003c0043c","32b0d98b560d1aa5","4ae5560034f48c09","eba910991d02ffaa","c4d8df8a226ee687","1478e93e10841e04","5965d6eaed55cf22","183daa048ebd0376","e46e380dc7e73ce6","1dd7b462b73b08ff","8d17e2aed00259c8","bdc9bec0a9ea9d4d","e556bf41407bf94b","0fbe0c2316e5a1cc","b5cf5933a174020b","77021e664807f689","86b6ac43abd98ad7","b6f88ffd4c4376ea","0036530cb208e65c","49fb7c7aa204bffb","711ea5646dabe050","ae904eb08154f70a","3f448c93387d48a0","e5bd26c86b5743e1","dca096fbe474c1b2","7070f13e7f03b16c","ca79241a5ef7bb67","bde515a407f16dc8"]);

export function addMusicSkills(skills: Skills) {
  const file = join(skills.dir, ".music.json"), shipped = new Skills(join(REPO, "skills")).list();
  let given: string[] = [];
  try { given = JSON.parse(readFileSync(file, "utf8")); } catch { /* 第一次 */ }
  for (const name of RETIRED) if (given.includes(name) && original.has(skills.rev(name))) skills.remove(name);
  for (const { name, title, description, body } of shipped) {
    if (given.includes(name)) { if (original.has(skills.rev(name))) skills.patch(name, skills.get(name).body, body, { title, description }); }
    else if (!skills.rev(name)) skills.create({ name, title, description, body });
  }
  mkdirSync(skills.dir, { recursive: true });
  const names = given.filter(name => !original.has(name));
  writeFileSync(file, JSON.stringify([...new Set([...names, ...shipped.map(s => s.name)])]));
}
