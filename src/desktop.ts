import { appFromEnv, type App } from "./app.js";
import { listFiles, readForPreview, resolveInRoot } from "./files.js";
import { MODES, type Mode } from "./permission.js";
import { snapshot } from "./presentation.js";
import { initTracing, shutdownTracing } from "./trace.js";

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`缺少${label}`);
  return value;
}

export function desktopActions(app: App) {
  return {
    send(text: unknown) {
      const message = string(text, "消息").trim();
      if (message.length > 1_000_000) throw new Error("消息太长");
      app.post(message);
    },
    approve(id: unknown, answer: unknown) {
      if (answer !== "y" && answer !== "a" && answer !== "n") throw new Error("无效的权限答复");
      if (!app.answer(string(id, "确认编号"), answer)) throw new Error("这条确认已处理");
    },
    setMode(value: unknown) {
      const mode = string(value, "权限模式") as Mode;
      if (!MODES.includes(mode)) throw new Error("无效的权限模式");
      app.setMode(mode);
    },
    newSession() {
      if (app.busy || app.inbox.size) throw new Error("当前会话还有消息在处理");
      app.newSession();
    },
    openSession(id: unknown) {
      if (app.busy || app.inbox.size) throw new Error("当前会话还有消息在处理");
      app.openSession(string(id, "会话编号"));
    },
    trashSession: (id: unknown) => app.trashSession(string(id, "会话编号")),
    compact: () => app.compactNow(),
    cancelTask: (id: unknown) => { app.cancelTask(string(id, "任务编号")); },
    listFiles: () => listFiles(app.root),
    previewFile(path: unknown) {
      const { type, body } = readForPreview(app.root, string(path, "文件路径"));
      return type.startsWith("image/")
        ? { type, base64: body.toString("base64") }
        : { type, text: body.toString("utf8") };
    },
    fileLocation: (path: unknown) => resolveInRoot(app.root, string(path, "文件路径")),
  };
}

export async function createDesktopRuntime() {
  const { app, mcp } = await appFromEnv("desktop", {
    mode: process.env.KOMO_MODE,
    draftSessions: true,
    session: (store) => process.argv.includes("--new") ? undefined : store.latest({ withMessages: true }) ?? undefined,
  });
  const traced = initTracing();
  const traceUi = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
  const traceBase = traced && traceUi ? `${traceUi}/project/${process.env.LANGFUSE_PROJECT_ID || "komo"}/traces/` : undefined;
  if (mcp.errors.length) console.warn("MCP", mcp.errors.join(" | "));
  return {
    actions: desktopActions(app),
    snapshot: () => snapshot(app, { traceBase }),
    on: app.on.bind(app),
    run: () => app.run({ merge: true }),
    async close() {
      app.inbox.close();
      for (const { id } of app.pendingApprovals) app.answer(id, "n");
      await mcp.close();
      await shutdownTracing();
    },
  };
}
