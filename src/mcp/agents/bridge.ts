// 先过滤会话可用工具，再按目录延迟提供低频原生工具和大型 MCP 目录的定义。
import { groupOf, searchHints } from "../../tools/catalog.js";
import { Type } from "@earendil-works/pi-ai";
import { MAX_TOOL_CHARS, defineTool, type ToolDef } from "../../tools/tool.js";
import { terms } from "../../shared/terms.js";

export const FIND_TOOL = "find_tool", USE_TOOL = "use_tool";
const BRIDGE_CHARS = 20_000, FIND_MATCHES = 5, FIND_CHARS = MAX_TOOL_CHARS - 800, NAMES_CHARS = 1_500;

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
  const large = mcp.reduce((n, t) => n + size(t), 0) >= BRIDGE_CHARS;
  return tools.filter(t => groupOf(t)?.lazy || (large && t.source?.startsWith("mcp:")));
}

export function listedTools(tools: readonly ToolDef[]): ToolDef[] {
  const hidden = new Set(hiddenTools(tools));
  if (!hidden.size) return [...tools];
  const categories = new Map<string,string[]>();
  for (const t of hidden) {
    const group = groupOf(t)?.title ?? "MCP";
    if (!categories.has(group)) categories.set(group, []);
    categories.get(group)!.push(t.name);
  }
  const names = [...categories].map(([group, names]) => group + " " + namesList(names)).join(" / ");
  return [
    ...tools.filter((t) => !hidden.has(t)),
    defineTool({
      name: FIND_TOOL, risk: "read",
      description: `Find a tool that is not in your tool list. Say what you want to do in a few words, or give the tool's name. Each match comes back with its description and exact input schema; run one with ${USE_TOOL}. Tools reached this way: ${names}`,
      parameters: Type.Object({ query: Type.String({ description: "What you want to do, in a few words, or a tool's exact name." }) }),
      run: ({ query }) => findTools([...hidden], query, tools.filter((t) => !hidden.has(t))),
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
  const exact = hidden.find((t) => t.name === q);
  const words = terms(q.replace(/[_-]+/g, " "));
  const ranked = asked.length ? asked : exact ? [exact] : hidden
    .map((t) => {
      const name = t.name.toLowerCase().replace(/[_-]+/g, " "), description = t.description.toLowerCase() + " " + searchHints(t);
      return { t, score: groupOf(t)?.title === q ? 10 : words.reduce((n, w) => n + (name.includes(w) ? 3 : description.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.t);
  // Budget for the serialized result, including schema, instructions and omitted names.
  const matches: { name: string; description: string; inputSchema: unknown }[] = [], notShown: string[] = [];
  const result = () => JSON.stringify({
    matches, ...(notShown.length && { alsoMatched:notShown }),
    next: asked.length ? "Call Komo tools directly by name, not through use_tool."
      : matches.length ? "Use use_tool with the exact name and arguments matching inputSchema. Look up omitted names separately."
      : notShown.length ? "Schemas too large. Try a narrower tool."
      : "Nothing matched. Try other words, or one of these names: " + namesList(hidden.map(t => t.name))
  });
  for (const t of ranked.slice(0, FIND_MATCHES)) {
    const match = { name:t.name, description:t.description, inputSchema:t.parameters };
    matches.push(match);
    if (result().length > FIND_CHARS) {
      match.description = t.description.slice(0, 240) + "…";
      if (result().length > FIND_CHARS) { matches.pop(); notShown.push(t.name.slice(0, 100)); }
    }
  }
  return result();
}

/** use_tool 拆成真正要跑的工具名和参数；别的调用原样返回 */
export function unwrapCall(name: string, args: unknown): { name: string; args: unknown } {
  if (name !== USE_TOOL) return { name, args };
  const a = (args ?? {}) as { name?: unknown; arguments?: unknown };
  if (typeof a.name !== "string" || !a.name.trim()) throw new Error(`${USE_TOOL} needs { "name": "the tool's exact name", "arguments": { ... } }; find the name and schema with ${FIND_TOOL}`);
  if (a.name === USE_TOOL || a.name === FIND_TOOL) throw new Error(`call ${a.name} directly, not through ${USE_TOOL}`);
  return { name: a.name, args: a.arguments ?? {} };
}
