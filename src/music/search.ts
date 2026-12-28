/**
 * 找一个适合扒谱的视频。YouTube 只管「相关」，伴奏、音色讲解、整场演唱会都会排进来，所以这里换几种问法一起搜，再自己排。
 * 打分参考 spotDL 的 utils/matching.py：歌名和人名分开比，没点名要的版本词扣分。目标不同：spotDL 要录音室原版，这里要能看见吉他、长度合适的演奏。
 */
import { MAX_SECONDS } from "./media.js";

export interface Found { url: string; title: string; channel: string; duration?: number; views?: number; verified?: boolean }
export interface Wanted { song?: string; artist?: string; version?: string }
export interface Ranked extends Found { score: number; labels: string[] }

/** 版本：标题里写了什么、用户要什么，都用同一套词 */
const VERSIONS: [string, RegExp][] = [
  ["jam", /\bjam(s|ming|med)?\b|improv|即兴|即興/i],
  ["live", /\blive\b|\bconcert\b|现场|現場|演唱会|演唱會/i],
  ["solo", /\bsolos?\b|独奏|獨奏/i],
  ["acoustic", /acoustic|unplugged|不插电|不插電|木吉他/i],
  ["fingerstyle", /finger ?(style|pick)|指弹|指彈/i],
  ["cover", /\bcover(ed)?\b|remake|翻弹|翻彈|翻奏/i],
  ["lesson", /lesson|tutorial|how to play|教学|教學/i],
  ["tab", /\btabs?\b|transcription|六线谱|六線譜|吉他谱|吉他譜/i],
];
/** 扒不出谱的：没人在弹，或者弹的不是吉他。用户点名要就不扣 */
const USELESS: [string, RegExp][] = [
  ["backing track, nobody plays the part", /backing ?track|jam ?track|karaoke|off vocal|伴奏带|伴奏帶/i],
  ["audio or lyrics only", /official (audio|lyric)|lyrics? video|\blyrics\b|\bvisuali[sz]er\b|歌词版|歌詞版/i],
  ["talk, not playing", /\btone\b|\bgear\b|\breview\b|\breact(s|ion)?\b|interview|unboxing|\bexplain(s|ed)?\b/i],
  ["compilation", /playlist|compilation|full (concert|album|show)|best of|合集/i],
  ["another instrument", /\b(drum|bass|piano|ukulele|violin|sax(ophone)?)\b(?! ?guitar)|鼓谱|钢琴|鋼琴|尤克里里|烏克麗麗/i],
];
const GUITAR = /guitar|吉他|\bsolos?\b|fret/i;

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}|['’‘`]/gu, "").toLowerCase();
/** 英文按词比；中日韩没有空格，整段比 */
const words = (s = ""): string[] => fold(s).match(/[a-z0-9]+|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]+/gu) ?? [];
function share(wanted: string[], text: string) {
  if (!wanted.length) return 1;
  const have = new Set(words(text)), whole = fold(text);
  return wanted.filter((w) => /^[a-z0-9]+$/.test(w) ? have.has(w) : whole.includes(w)).length / wanted.length;
}

/** 三种问法：照用户说的、看得见吉他的、画面里可能带谱的 */
export function queries({ song, artist, version }: Wanted): string[] {
  const name = [artist, song].map((v) => v?.trim()).filter(Boolean).join(" ");
  version = version?.trim() || undefined;
  return [...new Set([[name, version || (song ? "" : "guitar live")].join(" ").trim(), `${name} guitar ${version ?? ""}`.trim(), `${name} guitar cover tab`])];
}

export function rank(lists: Found[][], { song, artist, version = "" }: Wanted): Ranked[] {
  const name = words(song), who = words(artist), wants = VERSIONS.filter(([, re]) => re.test(version)).map(([v]) => v);
  const best = new Map<string, Found & { place: number }>();
  for (const [i, list] of lists.entries()) for (const [j, v] of list.entries()) {
    const place = (i ? 0.6 : 1) * (1 - j / Math.max(list.length, 10)), old = best.get(v.url);
    if (!old || place > old.place) best.set(v.url, { ...v, place });
  }
  const asked = `${song ?? ""} ${version}`;
  const all = [...best.values()].map(({ place, ...v }): Ranked => {
    const labels = VERSIONS.filter(([, re]) => re.test(v.title)).map(([l]) => l), bad = USELESS.filter(([, re]) => re.test(v.title) && !re.test(asked)).map(([l]) => l);
    const own = !!artist && !!v.verified && share(who, v.channel) === 1 && words(v.channel).every((w) => who.includes(w) || /^(official|vevo|music|channel|band|topic)$/.test(w));
    const score = 30 * place + 40 * share(name, v.title) + 20 * share(who, `${v.title} ${v.channel}`)
      + (USELESS.some(([, re]) => re.test(version) && re.test(v.title)) ? 40 : 0) + 20 * (wants.length ? labels.filter((l) => wants.includes(l)).length / wants.length : 0)
      + (labels.includes("tab") ? 10 : 0) + (GUITAR.test(v.title) ? 6 : 0) + (own ? 10 : 0)
      + 2 * Math.log10((v.views ?? 0) + 1) - 40 * bad.length - (v.duration && v.duration < 20 ? 20 : 0);
    return { ...v, score, labels: [...(own ? ["artist's own channel"] : []), ...labels, ...bad] };
  }).sort((a, b) => b.score - a.score);
  // 太长的扒不了，只有实在没有别的才给，让助手说得出为什么
  const short = all.filter((v) => !v.duration || v.duration <= MAX_SECONDS);
  return short.length ? short : all;
}

/** 首批可用结果到达后给其他问法一点时间。空列表不能掩盖网络错误。 */
export async function searchVideos(wanted: Wanted, search: (q: string, signal: AbortSignal) => Promise<Found[]>,
  signal?: AbortSignal, timeout = 15000, grace = 900): Promise<Ranked[]> {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(timeout);
  const combined = AbortSignal.any([stop.signal, deadline, ...(signal ? [signal] : [])]);
  const questions = queries(wanted);
  const lists: Found[][] = questions.map(() => []);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failure: unknown;
  try {
    const attempts = questions.map(async (q, i) => {
      try {
        lists[i] = await search(q, combined);
        if (!timer && lists[i].some((v) => v.duration && v.duration <= MAX_SECONDS))
          timer = setTimeout(() => stop.abort(), grace);
      } catch (error) { if (!combined.aborted) failure ??= error; }
    });
    await Promise.all(attempts);
    signal?.throwIfAborted();
    const found = rank(lists, wanted);
    if (!found.length && deadline.aborted) throw new Error("YouTube 搜索超时，请检查网络或代理后重试");
    if (!found.length && failure) throw failure;
    return found;
  } finally { clearTimeout(timer); }
}
