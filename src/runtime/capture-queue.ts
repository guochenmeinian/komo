/** 什么时候整理记忆：照 OpenMausBot，会话安静 QUIET_MS 后，把攒下的轮次一次读完；攒满 BATCH 轮就不等了，剩下的留给下一批。怎么整理见 memory/capture.ts */
import type { Brain } from "../harness/model.js";
import { extractMemories, type CaptureTurn } from "../memory/capture.js";
import type { Memory } from "../memory/store.js";
import { errText } from "../shared/errors.js";
import type { AppEvent } from "./events.js";

const QUIET_MS = Number(process.env.KOMO_CAPTURE_QUIET_MS) || 120_000;
const BATCH = 6;

export class CaptureQueue {
  private readonly queue = new Map<string, { turns: CaptureTurn[]; last: number }>();
  private readonly results = new Map<string, "empty" | "failed">();
  private running?: string;

  constructor(private readonly memory: Memory, private readonly brain: () => Brain | undefined, private readonly emit: (e: AppEvent) => void) {}

  add(sessionKey: string, turn: CaptureTurn) {
    const q = this.queue.get(sessionKey) ?? { turns: [], last: 0 };
    this.queue.set(sessionKey, { turns: [...q.turns, turn], last: Date.now() });
  }

  forget(sessionKey: string) {
    this.queue.delete(sessionKey);
    this.results.delete(sessionKey);
  }

  status(sessionKey: string) {
    if (this.running === sessionKey) return "running";
    if (this.queue.has(sessionKey)) return "pending";
    return this.results.get(sessionKey) ?? "idle";
  }

  /** 整理最早到期的一批，一次只做一个会话。正在回复时不要调 */
  async run(now = Date.now(), quietMs = QUIET_MS) {
    const brain = this.brain();
    if (this.running || !brain) return;
    const due = [...this.queue].find(([, q]) => q.turns.length >= BATCH || now - q.last >= quietMs);
    if (!due) return;
    const [key, q] = due;
    this.queue.delete(key);
    const turns = q.turns.splice(0, BATCH);
    if (q.turns.length) this.queue.set(key, q);
    this.running = key;
    const sessionId = key.replace(/^\w+:/, "");
    try {
      this.emit({ type: "state" });
      const events = await extractMemories({ brain, memory: this.memory, turns, sessionId: key });
      if (events.some((e) => e.type === "added")) this.results.delete(key);
      else this.results.set(key, "empty");
      for (const event of events) this.emit({ type: "memory", event, sessionId });
    } catch (e) {
      this.results.set(key, "failed");
      this.emit({ type: "error", sessionId, message: `记忆整理失败：${errText(e)}` });
    } finally {
      this.running = undefined;
      this.emit({ type: "state" });
    }
  }
}
