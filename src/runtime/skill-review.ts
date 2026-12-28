/**
 * 干完活之后复盘，思路来自 Hermes Agent（MIT）和 OpenMausBot 的 skill-review：
 *   攒够 STEPS 步工具调用、这段对话又安静下来后，让模型看一眼过程，值得记就写成技能。
 *   这期间技能已经被改过，就从头攒：模型刚自己记过，不用再记一遍。
 *   复盘只能新建或在末尾加一行，不能改写已有的技能；工具的输出不给它看，网页和文件里的话进不了技能。
 */
import type { Message } from "@earendil-works/pi-ai";
import { jsonIn } from "../engines/ask.js";
import { userTextsOf } from "../harness/context.js";
import { SKILL_REVIEW_SYSTEM } from "../harness/prompts/skill-review.js";
import type { SkillEvent, Skills } from "../memory/skills.js";

const STEPS = 8;
const QUIET_MS = Number(process.env.KOMO_SKILL_QUIET_MS) || 60_000;
const MAX_DIGEST = 24_000;

/** 一轮的经过：人的原话、用了什么工具和参数、成没成、最后的回复。不含工具输出 */
export function digestOf(messages: readonly Message[], reply: string): { text: string; steps: number } {
  const failed = new Set(messages.flatMap((m) => (m.role === "toolResult" && m.isError ? [m.toolCallId] : [])));
  const lines: string[] = [];
  let steps = 0;
  for (const m of messages) {
    if (m.role === "user") for (const t of userTextsOf([m])) lines.push(`[Person] ${t.slice(0, 2000)}`);
    if (m.role === "assistant") for (const c of m.content) if (c.type === "toolCall") {
      steps += 1;
      lines.push(`[step${failed.has(c.id) ? ", failed" : ""}] ${c.name} ${JSON.stringify(c.arguments).slice(0, 400)}`);
    }
  }
  lines.push(`[komo] ${reply.slice(0, 2000)}`);
  return { text: lines.join("\n"), steps };
}

export class SkillReview {
  private readonly open = new Map<string, { digests: string[]; steps: number; last: number }>();
  private running = false;

  constructor(private readonly o: { skills: Skills; ask: (system: string, text: string) => Promise<string>; onChange: (e: SkillEvent, sessionId: string) => void }) {}

  add(sessionId: string, messages: readonly Message[], reply: string, now = Date.now()) {
    const { text, steps } = digestOf(messages, reply);
    const s = this.open.get(sessionId) ?? { digests: [], steps: 0, last: 0 };
    this.open.set(sessionId, { digests: [...s.digests, text].slice(-12), steps: s.steps + steps, last: now });
  }

  forget(sessionId: string) { this.open.delete(sessionId); }

  async run(now = Date.now(), quietMs = QUIET_MS) {
    if (this.running || !this.o.skills.autoLearn) return;
    const due = [...this.open].find(([, s]) => s.steps >= STEPS && now - s.last >= quietMs);
    if (!due) return;
    const [sessionId, { digests }] = due;
    this.open.delete(sessionId);
    this.running = true;
    try {
      const { skills } = this.o;
      const prompt = `The skills komo already has:\n${skills.list().map((s) => `- ${s.name}: ${s.description}`).join("\n") || "(none)"}\n\nWhat happened, oldest first:\n${digests.join("\n\n").slice(-MAX_DIGEST)}`;
      const event = apply(skills, jsonIn(await this.o.ask(SKILL_REVIEW_SYSTEM, prompt)));
      if (event) this.o.onChange(event, sessionId);
    } catch { /* 复盘没成不打扰人，下次够步数再来 */ } finally { this.running = false; }
  }
}

function apply(skills: Skills, a: Record<string, unknown>): SkillEvent | null {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (a.action === "create") {
    const s = skills.create({ name: str(a.name), title: str(a.title), description: str(a.description), body: str(a.body) });
    return { action: "created", name: s.name, title: s.title, via: "review", rev: skills.rev(s.name) };
  }
  if (a.action === "note") {
    const before = skills.get(str(a.name)), s = skills.note(before.name, str(a.note));
    return s.body === before.body ? null : { action: "updated", name: s.name, title: s.title, via: "review", rev: skills.rev(s.name) };
  }
  return null;
}
