import { riskFromAnnotations } from "../../tools/permission.js";
import type { ToolDef } from "../../tools/tool.js";
import { AGENTS_PATHS, type AgentsCallResult, type AgentsToolInfo } from "./protocol.js";
import type { AgentsMount } from "./protocol.js";

/** Pi 在进程里直接用 HTTP 调 agents 服务；工具的权限在服务那一侧检查 */
export function agentsClient(mount: Pick<AgentsMount, "url" | "token">) {
  const post = async <T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> => {
    const response = await fetch(mount.url + path, {
      method: "POST", signal, body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: `Bearer ${mount.token}` },
    });
    const data = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `agents ${path} ${response.status}`);
    return data;
  };
  return {
    async tools(signal?: AbortSignal): Promise<ToolDef[]> {
      const { tools } = await post<{ tools: AgentsToolInfo[] }>(AGENTS_PATHS.list, {}, signal);
      return tools.map((tool) => ({
        name: tool.name, description: tool.description, parameters: tool.inputSchema as never, source: "agents",
        risk: riskFromAnnotations(tool.annotations),
        run: async (args, ctx) => {
          const result = await post<AgentsCallResult>(AGENTS_PATHS.call, { name: tool.name, arguments: args, ...(ctx.callId && { itemId: ctx.callId }) }, ctx.signal);
          const text = result.content.flatMap(c=>c.type==="text"?[c.text]:[]).join("\n");
          for(const c of result.content) if(c.type==="image") ctx.image?.(c.data);
          if (result.isError) throw new Error(text);
          return text;
        },
      }));
    },
  };
}
