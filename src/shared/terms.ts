const STOP = new Set("the a an and or of to in on for is are was be it this that what how why when where who which do does did you me my your we our with at by from about please can could would should".split(" "));
const PARTICLE = /[的了是我你他她它在吗呢吧啊和就也都很这那有个们么]/;

/** 检索词：拉丁词（去停用词）和中文二元组（去掉带虚词的） */
export function terms(text: string): string[] {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z0-9][a-z0-9._-]+/g) ?? []) if (!STOP.has(w)) out.add(w);
  for (const run of text.match(/[一-鿿]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) { const b = run.slice(i, i + 2); if (!PARTICLE.test(b)) out.add(b); }
  }
  return [...out];
}
