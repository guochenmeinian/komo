/** 右侧的聊天：能看到整份谱，能改谱，能让播放器循环几小节。 */
import type { Ask, Input } from "./codex.js";
import { describe, lastBar, type BarEdit, type Score } from "./score.js";

export interface Message { role: "user" | "assistant"; text: string; edited?: number[]; error?: boolean }
export interface Reply { reply: string; edits: BarEdit[]; loop: { from: number; to: number } | null }

const obj = (properties: Record<string, object>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const nullable = (o: object) => ({ anyOf: [o, { type: "null" }] });
const num = { type: "number" }, int = { type: "integer" }, str = { type: "string" };
const schema = obj({
  reply: str,
  edits: { type: "array", items: obj({
    bar: int,
    notes: nullable({ type: "array", items: obj({ beat: num, string: int, fret: int }) }),
    chords: nullable({ type: "array", items: obj({ beat: num, name: str }) }),
  }) },
  loop: nullable(obj({ from: int, to: int })),
});

const SYSTEM = `You are Komo, a guitar teacher sitting next to the user inside a tab app. The user sees the video and tab on the left and talks to you on the right.
Reply in the user's language, briefly and concretely: name bars, strings and frets. Plain text, no Markdown headings or tables.
The tab was transcribed automatically and can be wrong; notes marked ? are uncertain. Say so when it matters.
Only fill "edits" when the user asks for a change to the tab. An edit replaces the whole bar's notes (or chords), so include the ones that stay; use null for the part you leave alone. beat counts from 1 and may be fractional. fret counts from the capo.
Fill "loop" only when the user wants to hear or practise certain bars.
In your reply, only claim edits that are in "edits".`;

export function chat(ask: Ask, o: { title: string; score?: Score; status: string; history: Message[]; text: string; bars?: { from: number; to: number }; clip?: string; signal?: AbortSignal; onText?: (t: string) => void }): Promise<Reply> {
  const { score } = o;
  const context = [`Song: ${o.title}`, `Progress: ${o.status}`,
    score ? `${score.bpm} BPM, ${score.beatsPerBar} beats per bar, key ${score.key || "unknown"}, capo ${score.capo}, tuning string 1-6 MIDI ${score.tuning}, ${lastBar(score)} bars.\nTab as "bar | beat:chord | beat:string/fret":\n${describe(score)}` : "No tab yet.",
    ...(o.bars ? [`The user selected bars ${o.bars.from}-${o.bars.to}.${o.clip ? " Their audio is attached." : ""}`] : [])].join("\n");
  const past = o.history.slice(-12).map((m) => `${m.role === "user" ? "User" : "Komo"}: ${m.text}`).join("\n");
  const input: Input[] = [{ type: "text", text: `${context}\n\n${past ? `Earlier conversation:\n${past}\n\n` : ""}User: ${o.text}` }];
  if (o.clip) input.push({ type: "localAudio", path: o.clip });
  return ask<Reply>({ system: SYSTEM, input, schema, signal: o.signal, onText: (raw) => o.onText?.(partialReply(raw)) });
}

/** 从还没收完的 JSON 里取出 reply 已经到了的部分，让回复边生成边显示 */
export function partialReply(raw: string): string {
  const m = /"reply"\s*:\s*"((?:[^"\\]|\\.)*)/s.exec(raw);
  if (!m) return "";
  try { return JSON.parse(`"${m[1].replace(/\\u[\da-f]{0,3}$/i, "")}"`); } catch { return ""; }
}
