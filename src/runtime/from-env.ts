import { Hindsight } from "./hindsight.js";
import { createEngines, type EnginePaths } from "../engines/index.js";
import { brainFromEnv, type Brain } from "../harness/model.js";
import { fsRoot, loadMcp } from "../mcp/client.js";
import { configuredMcpServers } from "../mcp/config.js";
import { driverOf, ENGINE_LABELS, engineId } from "../shared/engine-id.js";
import { dataDir } from "../shared/paths.js";
import { MODES, type Mode } from "../tools/permission.js";
import { sandboxAvailable } from "../tools/shell.js";
import { App, type AppOptions } from "./app.js";
import type { Channel } from "./events.js";
import { SessionStore, type Session } from "./session.js";
import { validateWorkspace } from "./workspace.js";

/** 按环境变量装好一个 App：模型、文件 MCP、沙盒 bash。命令行和网页共用 */
export async function appFromEnv(channel: Channel, o: {
  mode?: string; draftSessions?: boolean; enginePaths?: EnginePaths; session?: (store: SessionStore) => Session | undefined;
  /** 已经装好的模型（桌面版从设置里来）；给了就不读环境变量 */
  brain?: Brain;
  /** 不在这里连 MCP（桌面版交给 McpManager 在后台连） */
  skipMcp?: boolean;
  music?: AppOptions["music"];
} = {}) {
  const engines = createEngines(o.enginePaths);
  // 没指定就用 Codex，没装 Codex 才用 Pi
  const defaultEngine = engineId(process.env.KOMO_ENGINE || (engines.codex ? "codex" : "pi"));
  const piConfigured = process.env.LLM_BASE_URL && process.env.LLM_API_KEY && (process.env.KOMO_MODEL || process.env.LLM_MODEL);
  const brain = o.brain ?? (piConfigured || (defaultEngine === "pi" && channel !== "desktop") ? brainFromEnv() : undefined);
  if (!engines[defaultEngine as keyof typeof engines] && !(defaultEngine === "pi" && brain) && channel !== "desktop") throw new Error(`${ENGINE_LABELS[driverOf(defaultEngine)!]} 未安装或找不到命令`);
  const root = fsRoot();
  const configured = o.skipMcp ? { servers: [], errors: [] } : configuredMcpServers();
  const mcp = o.skipMcp
    ? { tools: [], connections: [], errors: [] as string[], close: async () => {} }
    : await loadMcp(configured.servers);
  mcp.errors.unshift(...configured.errors);
  const store = new SessionStore();
  const mode = (MODES as string[]).includes(o.mode ?? "") ? (o.mode as Mode) : "auto";
  const app = new App({
    hindsight: Hindsight.desktop(),
    brain, engines, defaultEngine, root, channel, mode, extraTools: mcp.tools, shell: sandboxAvailable(),
    workspace: process.env.KOMO_FS_ROOT ? validateWorkspace(process.env.KOMO_FS_ROOT, dataDir()) : null,
    extract: process.env.KOMO_MEMORY_EXTRACT !== "0", session: o.session?.(store), draftSessions: o.draftSessions, music: o.music,
  });
  return { app, mcp };
}
