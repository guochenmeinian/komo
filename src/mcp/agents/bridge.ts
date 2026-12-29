/**
 * 工具桥，照 OpenMausBot server/drivers/agents-bridge.ts：MCP 工具的定义太大时（Notion 一家 65 个、约 4 万 token），
 * 每轮只列 komo 自己的工具加 find_tool / use_tool，用到哪个 MCP 工具再查它的说明和参数，用 use_tool 跑。
 * use_tool 在 host 里拆成真正的工具名，权限、校验和直接调用完全一样。
 */
import { Type } from "@earendil-works/pi-ai";
import { defineTool, type ToolDef } from "../../tools/tool.js";
import { terms } from "../../shared/terms.js";

export const FIND_TOOL = "find_tool", USE_TOOL = "use_tool";
const BRIDGE_CHARS = 20_000, FIND_MATCHES = 5, FIND_CHARS = 24_000, NAMES_CHARS = 1_500;

const size = (t: ToolDef) => JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters }).length;

function namesList(names: string[]) {
  let text = "";
  for (const [i, name] of names.entries()) {
    if (text.length + name.length + 20 > NAMES_CHARS) return `${text}, … and ${names.length - i} more.`;
    text += (i ? ", " : "") + name;
  }
  return `${text}.`;
}

/** 藏起来的工具（MCP 的）定义加起来不到 2 万字符时什么都不变 */
export function hiddenTools(tools: readonly ToolDef[]): ToolDef[] {
  const mcp = tools.filter((t) => t.source?.startsWith("mcp:"));
  return mcp.reduce((n, t) => n + size(t), 0) < BRIDGE_CHARS ? [] : mcp;
}

export function listedTools(tools: readonly ToolDef[]): ToolDef[] {
  const hidden = new Set(hiddenTools(tools));
  if (!hidden.size) return [...tools];
  const names = namesList([...hidden].map((t) => t.name));
  return [
    ...tools.filter((t) => !hidden.has(t)),
    defineTool({
      name: FIND_TOOL, risk: "read",
      description: `Find a tool that is not in your tool list. Say what you want to do in a few words, or give the tool's name. Each match comes back with its description and exact input schema; run one with ${USE_TOOL}. Tools reached this way: ${names}`,
      parameters: Type.Object({ query: Type.String({ description: "What you want to do, in a few words, or a tool's exact name." }) }),
      run: ({ query }) => findTools(hiddenTools(tools), query, tools.filter((t) => !hidden.has(t))),
    }),
    defineTool({
      name: USE_TOOL,
      description: `Run one tool that ${FIND_TOOL} gave you, by its exact name, with its input as arguments. It runs exactly as if you had called it directly: the same permissions, limits and refusals apply. Read the tool's input schema from ${FIND_TOOL} before the first call.`,
      parameters: Type.Object({
        name: Type.String({ description: `The tool's exact name, as ${FIND_TOOL} gave it.` }),
        arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "The tool's input, as its input schema describes it." })),
      }),
      run: () => { throw new Error(`${USE_TOOL} is routed by the agents host`); },
    }),
  ];
}

/** 名字里命中的词算 3 分，说明里命中算 1 分；给的正好是名字就只回那一个 */
export function findTools(hidden: readonly ToolDef[], query: string, own: readonly ToolDef[] = []): string {
  const q = query.trim();
  // 问的是 Komo 自己的工具：有的引擎把工具表收起来，模型会来这里找
  const asked = own.filter((t) => q.split(/[^\w-]+/).includes(t.name));
  if (asked.length) return JSON.stringify({ matches: asked.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters })), next: `These are Komo's own tools and already available: call them directly by name, not through ${USE_TOOL}.` });
  const exact = hidden.find((t) => t.name === q);
  const words = terms(q.replace(/[_-]+/g, " "));
  const ranked = exact ? [exact] : hidden
    .map((t) => {
      const name = t.name.toLowerCase().replace(/[_-]+/g, " "), description = t.description.toLowerCase();
      return { t, score: words.reduce((n, w) => n + (name.includes(w) ? 3 : description.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.t);
  const matches: { name: string; description: string; inputSchema: unknown }[] = [], notShown: string[] = [];
  let chars = 0;
  for (const t of ranked.slice(0, FIND_MATCHES)) {
    const match = { name: t.name, description: t.description, inputSchema: t.parameters };
    const n = JSON.stringify(match).length;
    if (matches.length && chars + n > FIND_CHARS) { notShown.push(t.name); continue; }
    matches.push(match);
    chars += n;
  }
  return JSON.stringify(matches.length
    ? { matches, ...(notShown.length && { alsoMatched: notShown }), next: `Run one with ${USE_TOOL}({ "name": "...", "arguments": { ... } }), with arguments that fit its inputSchema.${notShown.length ? ` alsoMatched were too large to show here: call ${FIND_TOOL} with one's exact name for its schema.` : ""}` }
    : { matches, next: `Nothing matched. Try other words, or one of these names: ${namesList(hidden.map((t) => t.name))}` });
}

/** use_tool 拆成真正要跑的工具名和参数；别的调用原样返回 */
export function unwrapCall(name: string, args: unknown): { name: string; args: unknown } {
  if (name !== USE_TOOL) return { name, args };
  const a = (args ?? {}) as { name?: unknown; arguments?: unknown };
  if (typeof a.name !== "string" || !a.name.trim()) throw new Error(`${USE_TOOL} needs { "name": "the tool's exact name", "arguments": { ... } }; find the name and schema with ${FIND_TOOL}`);
  if (a.name === USE_TOOL || a.name === FIND_TOOL) throw new Error(`call ${a.name} directly, not through ${USE_TOOL}`);
  return { name: a.name, args: a.arguments ?? {} };
}
