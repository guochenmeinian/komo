/** 什么时候整理记忆：照 OpenMausBot，会话安静 QUIET_MS 后，把攒下的最多 MAX_TURNS 轮一次读完。怎么整理见 memory/capture.ts */
import type { Brain } from "../harness/model.js";
import { extractMemories, type CaptureTurn } from "../memory/capture.js";
import type { Memory } from "../memory/store.js";
import { errText } from "../shared/errors.js";
import type { AppEvent } from "./events.js";

const QUIET_MS = Number(process.env.KOMO_CAPTURE_QUIET_MS) || 120_000;
const MAX_TURNS = 6;

export class CaptureQueue {
  private readonly queue = new Map<string, { turns: CaptureTurn[]; last: number }>();
  private running = false;

  constructor(private readonly memory: Memory, private readonly brain: () => Brain | undefined, private readonly emit: (e: AppEvent) => void) {}

  add(sessionKey: string, turn: CaptureTurn) {
    const q = this.queue.get(sessionKey) ?? { turns: [], last: 0 };
    this.queue.set(sessionKey, { turns: [...q.turns, turn].slice(-MAX_TURNS), last: Date.now() });
  }

  /** 整理一个安静够久的会话；一次只做一个。正在回复时不要调 */
  async run(now = Date.now(), quietMs = QUIET_MS) {
    const brain = this.brain();
    if (this.running || !brain) return;
    const due = [...this.queue].find(([, q]) => now - q.last >= quietMs);
    if (!due) return;
    const [sessionId, { turns }] = due;
    this.queue.delete(sessionId);
    this.running = true;
    try {
      for (const event of await extractMemories({ brain, memory: this.memory, turns, sessionId })) this.emit({ type: "memory", event, sessionId: sessionId.replace(/^\w+:/, "") });
      this.emit({ type: "state" });
    } catch (e) {
      this.emit({ type: "error", message: `记忆整理失败：${errText(e)}` });
    } finally {
      this.running = false;
    }
  }
}
