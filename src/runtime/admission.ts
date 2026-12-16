/**
 * 一条消息来了怎么接，照 OpenMausBot 的 server/admission.ts：纯函数，不做 IO，只看消息和当前状态。
 *
 *   direct        会话空闲：start（进持久队列，执行器马上认领）；执行器在跑别的会话：queue
 *   direct-busy   这个会话正在跑一轮：引擎能插话、引擎和权限上限都和这一轮一样、前面没有排着的消息 → steer；否则 queue
 *   定时任务和委派结果从不插话，各自一轮
 */
export type AdmissionSurface = "direct" | "direct-busy";
export type FollowUp = "steer" | "queue";

export interface AdmissionMessage {
  /** 这一轮的引擎有 steer */
  engineCanSteer?: boolean;
  /** 引擎和权限上限都和正在跑的这一轮相同 */
  sameTurnSettings?: boolean;
  /** 定时任务或委派结果：不是人此刻说的话 */
  automated?: boolean;
  followUp?: FollowUp;
}

export interface AdmissionState {
  /** 执行器在跑别的会话 */
  workerBusy?: boolean;
  /** 同一会话里还有更早的消息在排队：插话会让它们后到 */
  queuedAhead?: boolean;
}

export type AdmissionQueueReason = "worker-busy" | "chose" | "engine" | "settings" | "automated" | "behind";
export type AdmissionDecision =
  | { action: "steer" }
  | { action: "queue"; reason: AdmissionQueueReason }
  | { action: "start" };

export function admit(surface: AdmissionSurface, message: AdmissionMessage = {}, state: AdmissionState = {}): AdmissionDecision {
  switch (surface) {
    case "direct-busy":
      if (message.automated) return { action: "queue", reason: "automated" };
      if (message.followUp === "queue") return { action: "queue", reason: "chose" };
      if (message.engineCanSteer !== true) return { action: "queue", reason: "engine" };
      if (message.sameTurnSettings !== true) return { action: "queue", reason: "settings" };
      if (state.queuedAhead) return { action: "queue", reason: "behind" };
      return { action: "steer" };
    case "direct":
      return state.workerBusy ? { action: "queue", reason: "worker-busy" } : { action: "start" };
  }
}
