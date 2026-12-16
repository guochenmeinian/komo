/**
 * 权限：每次工具调用之前决定直接执行还是先问用户。
 *
 *   风险      read          只读，例如 list_directory、get_time
 *             write         有改动但不会丢东西，例如 create_directory、remember
 *             destructive   可能覆盖或删除已有内容，例如 write_file、move_file、forget、bash
 *   来源      MCP 工具看服务给的 annotations：readOnlyHint → read，destructiveHint=false → write，其余 → destructive（协议的默认值）；
 *             内置工具在 ToolDef.risk 里自己写；什么都没写的按 destructive
 *   模式      ask   只读直接执行，其他都问
 *             auto  只读和 write 直接执行，destructive 先问（默认）
 *             full  都直接执行
 *   回答      y 允许这一次 · a 这个会话里这个工具都允许 · n 拒绝（拒绝作为错误结果交回模型）
 *
 * 权限决定"做不做"，沙盒（shell.ts）决定"最多能做到什么"：full 模式下 bash 也出不了 sandbox 目录、上不了网。
 */
import type { ToolDef } from "./tools.js";

export type Risk = "read" | "write" | "destructive";
export type Mode = "ask" | "auto" | "full";
export const MODES: Mode[] = ["ask", "auto", "full"];

export const RISK_LABEL: Record<Risk, string> = { read: "只读", write: "修改", destructive: "可能覆盖或删除" };
export const MODE_LABEL: Record<Mode, string> = {
  ask: "查看无需确认，修改或运行命令前询问",
  auto: "可直接改工作区文件，运行命令前询问",
  full: "运行命令、删除文件也不再询问",
};

export const riskOf = (tool: ToolDef, args: unknown): Risk =>
  typeof tool.risk === "function" ? tool.risk(args) : tool.risk ?? "destructive";

export const needsApproval = (mode: Mode, risk: Risk) =>
  mode === "ask" ? risk !== "read" : mode === "auto" ? risk === "destructive" : false;

/** MCP 工具的 annotations → 风险 */
export function riskFromAnnotations(a?: { readOnlyHint?: boolean; destructiveHint?: boolean }): Risk {
  if (a?.readOnlyHint) return "read";
  if (a?.destructiveHint === false) return "write";
  return "destructive";
}

export type Answer = "y" | "n" | "a";
export interface ApprovalRequest { tool: string; args: unknown; risk: Risk; mode: Mode; itemId?: string }

/** 这次调用怎么放行的，记到 tool 观测的 metadata.permission */
export type Verdict = "not-needed" | "approved" | "always" | "denied";
export interface PermitResult { allowed: boolean; verdict: Verdict; risk: Risk }

export class Permissions {
  /** 这个会话里回答过 a 的工具 */
  private always = new Set<string>();

  constructor(public mode: Mode, private ask: (req: ApprovalRequest) => Promise<Answer>) {}

  /** An accepted message keeps its permission ceiling even if the session mode is later relaxed. */
  effectiveMode(ceiling?: Mode) {
    return ceiling && MODES.indexOf(ceiling) < MODES.indexOf(this.mode) ? ceiling : this.mode;
  }

  check(tool: ToolDef, args: unknown, itemId?: string, ceiling?: Mode): Promise<PermitResult> {
    return this.decide(tool.name, riskOf(tool, args), args, itemId, ceiling);
  }

  /** 引擎发来的 request.opened 只有工具名和风险等级 */
  async decide(tool: string, risk: Risk, args: unknown, itemId?: string, ceiling?: Mode): Promise<PermitResult> {
    const mode = this.effectiveMode(ceiling);
    if (!needsApproval(mode, risk)) return { allowed: true, verdict: "not-needed", risk };
    if (this.always.has(tool)) return { allowed: true, verdict: "always", risk };
    const a = await this.ask({ tool, args, risk, mode, itemId });
    if (a === "a") this.always.add(tool);
    return { allowed: a !== "n", verdict: a === "n" ? "denied" : a === "a" ? "always" : "approved", risk };
  }

  /** 换会话时清掉"都允许" */
  reset() { this.always.clear(); }
}

/** 用户输入转成回答；认不出来的按拒绝 */
export const parseAnswer = (s: string): Answer => {
  const t = s.trim().toLowerCase();
  return t === "y" || t === "yes" || t === "是" ? "y" : t === "a" || t === "always" ? "a" : "n";
};
