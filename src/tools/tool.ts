/**
 * 工具：名字、说明、参数（TypeBox 写的 JSON Schema，模型看到的就是它）、run。
 * run 返回字符串，出错就抛，循环会把错误当成工具结果交回模型，让它自己改。
 */
import { Type, type Static, type TSchema, type Tool } from "@earendil-works/pi-ai";

/** 工具结果交给模型前最多留这么多字 */
export const MAX_TOOL_CHARS = 16_000;

export interface ToolContext {
  /** 当前时间；测试里可以固定 */
  now: () => Date;
  signal?: AbortSignal;
  /** 这次调用在模型那边的编号，和界面上的工具条目对得上 */
  callId?: string;
  image?: (pngBase64:string) => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ToolDef<P extends TSchema = any> {
  name: string;
  description: string;
  parameters: P;
  /** 工具从哪来：内置不写，MCP 是 mcp:<server>；记到 tool 观测的 metadata 里 */
  source?: string;
  /** 风险等级，决定要不要先问用户（见 permission.ts）；可以按参数算 */
  risk?: "read" | "write" | "destructive" | ((args: Static<P>) => "read" | "write" | "destructive");
  run: (args: Static<P>, ctx: ToolContext) => Promise<string> | string;
}

/** 写工具时用它，参数类型从 schema 推出来 */
export const defineTool = <P extends TSchema>(t: ToolDef<P>): ToolDef => t;

export const toTool = (t: ToolDef): Tool => ({ name: t.name, description: t.description, parameters: t.parameters });

export const getTime = defineTool({
  name: "get_time",
  risk: "read",
  description: "Get the current date and time, optionally in a given IANA timezone such as Europe/London.",
  parameters: Type.Object({ timezone: Type.Optional(Type.String({ description: "IANA timezone, default this computer's" })) }),
  run: ({ timezone }, ctx) => ctx.now().toLocaleString("zh-CN", { timeZone: timezone || undefined, dateStyle: "full", timeStyle: "short" }),
});

export const calculate = defineTool({
  name: "calculate",
  risk: "read",
  description: "Evaluate an arithmetic expression with + - * / % ** and parentheses, e.g. (54 + 12.5) / 3.",
  parameters: Type.Object({ expression: Type.String() }),
  run: ({ expression }) => {
    if (!/^[\d\s+\-*/%.()]+$/.test(expression)) throw new Error("only numbers, spaces and + - * / % ** ( ) are allowed");
    const v = Function(`"use strict"; return (${expression});`)() as unknown;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`not a finite number: ${String(v)}`);
    return String(v);
  },
});

export const BUILTIN_TOOLS: ToolDef[] = [getTime, calculate];
