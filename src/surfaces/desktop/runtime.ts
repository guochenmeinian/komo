import { Knowledge } from "./knowledge.js";
import { memoryService } from "./hindsight.js";
import { conversations as visibleMessages, searchSessions } from "../../runtime/views.js";
import { readdirSync, constants, copyFileSync, existsSync, readFileSync, rmdirSync, statSync, mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, extname, join } from "node:path";
import { appFromEnv } from "../../runtime/from-env.js";
import type { App } from "../../runtime/app.js";
import type { PiProvider } from "../../runtime/engine-registry.js";
import { DesktopSettings } from "./settings.js";
import { driverOf, ENGINE_LABELS, engineId, type DriverKind, type EngineId } from "../../shared/engine-id.js";
import { McpManager, MissingGithubToken, type McpPreset, type McpServerInput } from "./mcp-manager.js";
import { brainFrom, llmConfigFromEnv, type Brain, type LlmConfig } from "../../harness/model.js";
import { Conversations } from "../conversations.js";
import { DesktopConnections } from "./connections.js";
import {
  accountHome, AUTH_ENV, endpointFrom, endpointView, instanceName, newInstanceId, type EndpointConfig, type NativeDriver,
} from "../../engines/instances.js";
import { probeModels } from "../../engines/probe.js";
import { SignIns } from "../../engines/sign-in.js";
import { brainForEndpoint, modelsForEndpoint, presetBaseUrl, presetOf, presetViews, probeApi } from "../../engines/api-providers.js";
import { openBrowser } from "../../mcp/oauth.js";
import { loadShellPath } from "../../shared/shell-path.js";
import { listFiles, readForPreview, resolveInRoot } from "../files.js";
import { createNote, folderRoot, knowledgeHome, moveFile, obsidianVaults, readNote, restoreFile, STUDY, trashFile, viewFolder, writeNote, type Trashed } from "./folder.js";
import { namedIcons } from "./icons.js";
import { shortTitle, TITLE_PROMPT, titleSource } from "../../runtime/title.js";
import { MODES, type Mode } from "../../tools/permission.js";
import { initTracing, shutdownTracing } from "../../shared/trace.js";
import { githubDeviceLogin } from "./github-login.js";
import { isMedia, mediaExtensions, openSongs, songActions } from "./songs.js";
import { addMusicSkills } from "../../music/skills.js";

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`缺少${label}`);
  return value;
}

export function desktopActions(app: App, conversations: Conversations, folder: () => string | undefined = () => undefined) {
  const workspace = () => app.workspaceOf(app.getSession(conversations.selectedId));
  const home=knowledgeHome(app.dataDir);
  const external=()=>{ const root=folder(); return !!root && root!==home; };
  // 笔记放在别的文件夹时，导入的教材另外列出来；都在知识库里就不用
  function catalog() {
    if (!external()) return [];
    return readdirSync(home,{withFileTypes:true}).filter(e=>e.isFile() && !e.name.startsWith(".") && /\.pdf$/i.test(e.name))
      .map(e=>({name:e.name,path:join(home,e.name)}));
  }
  let active:Knowledge|undefined;
  function knowledge() {
    const root=folder() ?? home;
    if(active?.root!==root) {
      active?.close();
      active=new Knowledge(join(app.dataDir,"knowledge"),root,catalog,!external());
    }
    return active;
  }
  let search: AbortController | undefined;
  return {
    searchSessions(query: unknown) {
      search?.abort();
      search = new AbortController();
      return searchSessions(app.store, string(query, "搜索词"), search.signal);
    },
    send(text: unknown, sessionId?: unknown, sendId?: unknown) {
      const message = string(text, "消息").trim();
      if (message.length > 1_000_000) throw new Error("消息太长");
      return conversations.send(message, sessionId === undefined ? undefined : string(sessionId, "会话编号"),
        sendId === undefined ? undefined : string(sendId, "发送编号"));
    },
    cancelSend(sendId: unknown, sessionId: unknown) {
      conversations.cancelSend(string(sendId, "发送编号"), string(sessionId, "会话编号"));
    },
    retry(turnId: unknown, sessionId: unknown) {
      conversations.retry(string(turnId, "执行编号"), string(sessionId, "会话编号"));
    },
    review(turnId: unknown, sessionId: unknown) {
      conversations.review(string(turnId, "执行编号"), string(sessionId, "会话编号"));
    },
    approve(id: unknown, answer: unknown, sessionId?: unknown) {
      if (answer !== "y" && answer !== "a" && answer !== "n") throw new Error("无效的权限答复");
      if (!conversations.approve(string(id, "确认编号"), answer, sessionId === undefined ? undefined : string(sessionId, "会话编号"))) {
        throw new Error("这条确认已处理或不属于当前会话");
      }
    },
    setSessionTools: (change: unknown, sessionId: unknown) => app.setSessionTools(change, app.getSession(string(sessionId, "会话编号"))),
    setMode(value: unknown, sessionId?: unknown) {
      const mode = string(value, "权限模式") as Mode;
      if (!MODES.includes(mode)) throw new Error("无效的权限模式");
      conversations.setMode(mode, sessionId === undefined ? undefined : string(sessionId, "会话编号"));
    },
    setEngine: (value: unknown, sessionId?: unknown) => conversations.setEngine(value, sessionId === undefined ? undefined : string(sessionId, "会话编号")),
    stop: (sessionId?: unknown, turnId?: unknown) => conversations.stop(sessionId === undefined ? undefined : string(sessionId, "会话编号"),
      turnId === undefined ? undefined : string(turnId, "执行编号")),
    newSession: (reuse?: unknown) => conversations.newSession(reuse === true),
    openSession: (id: unknown) => conversations.openSession(string(id, "会话编号")),
    renameSession(id: unknown, title: unknown) {
      app.getSession(string(id, "会话编号")).rename(string(title, "会话名"));
      app.refresh();
    },
    /** 只给建议，改不改由人决定 */
    async suggestTitle(value: unknown) {
      const id = app.getSession(string(value, "会话编号")).id;
      const messages = visibleMessages(app.store, app.session).find((c) => c.id === id)?.messages ?? [];
      if (!messages.length) throw new Error("聊几句再让 AI 起名");
      return shortTitle(await app.ask(TITLE_PROMPT, titleSource(messages)));
    },
    trashSession: (id: unknown) => conversations.trashSession(string(id, "会话编号")),
    restoreSession: (id: unknown) => conversations.restoreSession(string(id, "会话编号")),
    promptView: (sessionId: unknown) => app.promptView(app.getSession(string(sessionId, "会话编号"))),
    cancelTask: (id: unknown) => { app.cancelTask(string(id, "任务编号")); },
    engineModels: (engine: unknown) => app.listEngineModels(engineId(engine)),
    setEngineChoice(engine: unknown, change: unknown, sessionId?: unknown) {
      const c = (change ?? {}) as Record<string, unknown>;
      const opt = (v: unknown, name: string) => (v === null || v === "" ? null : v === undefined ? undefined : string(v, name));
      app.setEngineChoice(engineId(engine), {
        model: opt(c.model, "模型") as string | undefined, effort: opt(c.effort, "推理强度") as string | undefined,
        fast: c.fast === null ? null : typeof c.fast === "boolean" ? c.fast : undefined,
      }, app.getSession(sessionId === undefined ? conversations.selectedId : string(sessionId, "会话编号")));
    },
    skillSet(name: unknown, enabled: unknown) { app.skills.setEnabled(string(name, "技能"), enabled === true); app.refresh(); },
    skillRemove(name: unknown) { app.skills.remove(string(name, "技能")); app.refresh(); },
    skillUndo(name: unknown, rev?: unknown) { app.skills.undo(string(name, "技能"), rev === undefined ? undefined : String(rev)); app.refresh(); },
    skillAutoLearn(on: unknown) { app.skills.autoLearn = on === true; app.refresh(); },
    briefConfigure(change: unknown) {
      const { enabled, time } = (change ?? {}) as Record<string, unknown>;
      app.brief!.configure({ enabled: typeof enabled === "boolean" ? enabled : undefined, time: time === undefined ? undefined : string(time, "时间") });
    },
    briefRemoveSource: (id: unknown) => { app.brief!.removeSource(string(id, "来源编号")); },
    briefClose: (id: unknown) => app.brief!.close(string(id, "简报条目")),
    briefCheck() { void app.brief!.check(new Date(), true); app.refresh(); },
    listFiles: () => listFiles(workspace()),
    previewFile(path: unknown) {
      const { type, body } = readForPreview(workspace(), string(path, "文件路径"));
      return type.startsWith("image/")
        ? { type, base64: body.toString("base64") }
        : { type, text: body.toString("utf8") };
    },
    closeKnowledge() { active?.close(); active=undefined; },
    knowledgeBooks() { return knowledge().refresh(); },
    indexedBook(name:unknown) {
      return knowledge().indexedBook(string(name,"书名"));
    },
    knowledgeSearch(query:unknown,offset=0) {
      return knowledge().search(string(query,"检索词"),offset);
    },
    importBooks(paths:string[]) {
      const added=[];
      for (const file of paths) {
        const name=basename(file);
        if (name.startsWith(".") || !/\.pdf$/i.test(name) || statSync(file).size>ATTACH_MAX) throw Error("请选择 50 MB 以内的 PDF");
        const target=join(home,name);
        if (existsSync(target)) throw Error(name+" 已在「笔记」里，请使用不同的文件名");
        copyFileSync(file,target,constants.COPYFILE_EXCL);
        added.push({name,path:target});
      }
      return added;
    },
    async studyFile(value: unknown) {
      const path = string(value, "文件");
      const roots = [join(app.dataDir, "workspaces", "attachments"), home, folder(), workspace()].filter((r) => r !== undefined);
      const found = roots.map((r) => { try { return resolveInRoot(r, path); } catch { return undefined; } }).find((f) => f !== undefined);
      const full = found ?? resolveInRoot(workspace(), path);
      if (!STUDY.test(full) || statSync(full).size > ATTACH_MAX) throw Error("文件格式不支持或超过 50 MB");
      return readFile(full);
    },
    async studyClip(sessionId: unknown, data: unknown) {
      const id = app.getSession(string(sessionId, "会话编号")).id;
      if (!/^[a-f0-9]{8}$/.test(id) || !(data instanceof Uint8Array) || data.length > 12 * 1024 * 1024 ||
          !Buffer.from(data.subarray(0, 8)).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw Error("所选区域无效或过大");
      const dir = join(app.dataDir, "workspaces", "attachments", id);
      mkdirSync(dir, { recursive: true });
      const path = join(dir, "selection-" + randomUUID() + ".png");
      await writeFile(path, data, { flag: "wx" });
      return path;
    },
    /** 对话做出来的和弦谱，放进那段对话的附件。同名的只覆盖 Komo 自己做的，别的文件另起名字 */
    async chartSave(sessionId: unknown, name: unknown, xml: unknown, replace?: unknown) {
      const id = app.getSession(string(sessionId, "会话编号")).id, body = string(xml, "谱面");
      if (!/^[a-f0-9]{8}$/.test(id) || body.length > 2 * 1024 * 1024 || !body.includes(CHART_MARK)) throw Error("谱面无效");
      const root = join(app.dataDir, "workspaces", "attachments"), ours = (path: string) => existsSync(path) && readFileSync(path, "utf8").includes(CHART_MARK);
      let path: string;
      if (replace !== undefined) {
        path = resolveInRoot(root, string(replace, "谱面"));
        if (!path.endsWith(".musicxml") || !ours(path)) throw Error("只能修改 Komo 做的和弦谱");
      } else {
        const stem = string(name, "曲名").replace(/[^\p{L}\p{N} ._'()-]/gu, " ").replace(/^[. ]+/, "").trim().slice(0, 60) || "和弦谱";
        mkdirSync(join(root, id), { recursive: true });
        path = join(root, id, stem + ".musicxml");
        // Keep new TABs separate from stored fingerings keyed by file path.
        for (let n = 2; existsSync(path); n++) {
          const old = readFileSync(path, "utf8");
          if (old.includes(CHART_MARK) && !old.includes("<staff-tuning") && !body.includes("<staff-tuning")) break;
          path = join(root, id, `${stem} (${n}).musicxml`);
        }
      }
      await writeFile(path + ".tmp", body, "utf8");
      await rename(path + ".tmp", path);
      return path;
    },
    fileLocation: (path: unknown) => resolveInRoot(workspace(), string(path, "文件路径")),
    setWorkspace: (path: unknown, sessionId?: unknown) => {
      const session = app.getSession(sessionId === undefined ? conversations.selectedId : string(sessionId, "会话编号"));
      // 已经开始的会话目录固定（同 OpenMausBot），选了别的目录就用它新开一个会话
      return app.setWorkspace(path, session.messageCount ? app.getSession(conversations.newSession()) : session);
    },
    attach: (paths: unknown, sessionId: unknown) => {
      if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) throw new Error("无效的文件");
      return attachFiles(app.dataDir, string(sessionId, "会话编号"), paths);
    },
  };
}

const CHART_MARK = 'name="komo-chart"';
const ATTACH_MAX = 50 * 1024 * 1024;

/** 附件复制进会话自己的附件目录（在 workspaces 下，读工具和引擎都能读到），消息里只带路径 */
export function attachFiles(dataDir: string, sessionId: string, paths: string[]) {
  if (!/^[a-f0-9]{8}$/.test(sessionId)) throw new Error("无效的会话编号");
  const dir = join(dataDir, "workspaces", "attachments", sessionId);
  mkdirSync(dir, { recursive: true });
  return paths.slice(0, 10).map((source) => {
    const info = statSync(source);
    if (!info.isFile()) throw new Error(`不是文件：${basename(source)}`);
    if (info.size > ATTACH_MAX) throw new Error(`${basename(source)} 超过 50 MB`);
    const ext = extname(source), stem = basename(source, ext);
    let target = join(dir, basename(source));
    for (let n = 2; existsSync(target); n++) target = join(dir, `${stem} (${n})${ext}`);
    copyFileSync(source, target);
    return { name: basename(target), path: target, size: info.size };
  });
}

export type EngineState = "ready" | "setup" | "signed-out" | "missing" | "failed" | "checking";

const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
/** 想在终端里登录的人复制这一行；另加的账号带上自己的目录，并清掉环境里的 key */
function loginCommand(id: EngineId, path: string | null, home?: string) {
  const driver = driverOf(id) as NativeDriver;
  const args = driver === "claude" ? "auth login" : "login";
  if (!home) return `${driver} ${args}`;
  return `(unset ${AUTH_ENV[driver].join(" ")}; ${driver === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"}=${quote(home)} ${quote(path ?? driver)} ${args})`;
}

const SETUP: Record<NativeDriver, { install: string; update: string }> = {
  claude: { install: "curl -fsSL https://claude.ai/install.sh | bash", update: "claude update" },
  codex: { install: "npm install -g @openai/codex", update: "npm install -g @openai/codex@latest" },
};

/** 每个账号、接口现在能不能用，不能用的原因；界面靠它决定能不能选。密钥只说有没有 */
export function engineStates(app: App, connections: DesktopConnections, settings: DesktopSettings, signIns?: SignIns, envLlm?: LlmConfig | null, llmError?: string | null) {
  const hidden = new Set(settings.hidden);
  const api = ["pi", ...Object.keys(settings.instances).filter((id) => driverOf(id) === "pi")].map((id) => {
    const endpoint = id === "pi" ? settings.llm ?? envLlm ?? undefined : settings.instances[id].endpoint;
    const ready = !!app.engines[id];
    return {
      id, driver: "pi" as const, kind: id === "pi" ? "default" : "api", label: id === "pi" ? ENGINE_LABELS.pi : settings.instances[id].name,
      state: (ready ? "ready" : "setup") as EngineState, available: ready, hidden: hidden.has(id), detail: endpoint?.model ?? null,
      envReady: id === "pi" && !!envLlm, endpoint: endpoint ? endpointView(endpoint) : null, source: id !== "pi" || settings.llm ? "settings" : envLlm ? "env" : null,
      error: id === "pi" ? llmError ?? null : null,
    };
  });
  const native = connections.ids.map((id) => {
    const scan = connections.last.get(id);
    const config = settings.instances[id];
    const driver = driverOf(id) as NativeDriver;
    const state: EngineState = !scan ? (app.engines[id] ? "checking" : "missing")
      : scan.state !== "ready" ? scan.state
      : scan.login === "signed-out" ? "signed-out" : "ready";
    return {
      id, driver, kind: config?.kind ?? "default", label: config?.name ?? ENGINE_LABELS[driver],
      state, available: state === "ready" || state === "checking", hidden: hidden.has(id),
      detail: scan?.version ?? null, path: scan?.path ?? null, manual: scan?.manual ?? false,
      login: scan?.login ?? null, email: scan?.email ?? null, plan: scan?.plan ?? null, method: scan?.method ?? null,
      home: config?.home ?? null, endpoint: config?.endpoint ? endpointView(config.endpoint) : null,
      signIn: signIns?.view(id) ?? null, loginCommand: loginCommand(id, scan?.path ?? null, config?.home), ...SETUP[driver],
    };
  });
  return [...api, ...native];
}

export async function createDesktopRuntime(userData: string, resolveProxy?: (url: string) => Promise<string>) {
  const settings = new DesktopSettings(join(userData, "settings.json"));
  const connections = new DesktopConnections(join(userData, "coding-agents.json"), () => settings.instances);
  const envLlm = llmConfigFromEnv();
  let brain: Brain | undefined;
  let llmError: string | null = null;
  try {
    brain = settings.llm ? brainForEndpoint(settings.llm) : envLlm ? brainFrom(envLlm) : undefined;
  } catch (error) {
    llmError = error instanceof Error ? error.message : String(error);
  }
  const songs = openSongs(userData);
  const { app } = await appFromEnv("desktop", {
    music: songs.music,
    mode: process.env.KOMO_MODE,
    draftSessions: true,
    enginePaths: connections.paths,
    brain,
    skipMcp: true,
    session: (store) => process.argv.includes("--new") ? undefined : store.latest({ withMessages: true }) ?? undefined,
  });
  if (settings.profile) app.profile = settings.profile;
  app.memoryProvider = settings.data.memoryProvider ?? (process.env.KOMO_MEMORY_PROVIDER === "codex" ||
    (!settings.llm && !envLlm && process.env.KOMO_MEMORY_PROVIDER !== "api") ? "codex" : "api");
  const service = memoryService(app,userData, () => settings.llm ?? envLlm);
  addMusicSkills(app.skills);
  const mcp = new McpManager(settings, (tools) => app.setExtraTools(tools), join(app.dataDir, "mcp-auth.json"));
  let githubLogin: ReturnType<typeof githubDeviceLogin> | undefined;
  const initialTools = mcp.start();
  const traced = initTracing();
  const traceUi = process.env.LANGFUSE_UI || process.env.LANGFUSE_HOST;
  const traceBase = traced && traceUi ? `${traceUi}/project/${process.env.LANGFUSE_PROJECT_ID || "komo"}/traces/` : undefined;
  let traceUp = false;
  const pingLangfuse = async () => {
    const up = !!process.env.LANGFUSE_HOST && await fetch(`${process.env.LANGFUSE_HOST}/api/public/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
    if (up !== traceUp) { traceUp = up; app.refresh(); }
  };
  if (traceBase) { void pingLangfuse(); setInterval(() => void pingLangfuse(), 15_000).unref(); }
  if (settings.workspace) {
    try { app.setDefaultWorkspace(settings.workspace); } catch { /* 文件夹不在了就用每个会话自己的目录 */ }
  }
  void app.prepare();
  const conversations = new Conversations(app);
  const home = knowledgeHome(app.dataDir), spaces = join(app.dataDir, "workspaces");
  // 每段对话有自己的工作文件夹，没用过的是空的。rmdir 只删得掉空文件夹，再打开那段对话时会重新建
  for (const id of readdirSync(spaces)) {
    if (/^[a-f0-9]{8}$/.test(id) && id !== conversations.selectedId) try { rmdirSync(join(spaces, id)); } catch { /* 里面有东西 */ }
  }
  // 旧版本在 Komo 和外部文件夹之间切换。本机没有笔记时，接回上次用的那个文件夹
  const { folder: chosen, lastVault } = settings.data;
  if (lastVault && (chosen || (existsSync(lastVault) && !readdirSync(home).some(name => /\.(md|markdown)$/i.test(name))))) {
    settings.update((data) => { data.folder ??= lastVault; delete data.lastVault; });
  }
  const currentFolder = () => settings.data.folder || home;
  const {closeKnowledge,...base} = desktopActions(app, conversations, currentFolder);
  app.notesFolder = () => existsSync(currentFolder()) ? folderRoot(currentFolder()) : undefined;
  // 这次运行打开过的工作区：换文件夹时，上一个里没存完的笔记还能写回去
  const roots = new Set<string>();
  const trashed = new Map<string, Trashed>();
  const openFolder = async (path: unknown) => {
    const root = folderRoot(string(path, "文件夹")), view = await viewFolder(root);
    if(root!==currentFolder()) closeKnowledge();
    settings.update((data) => { data.folder = root; });
    roots.add(root);
    return view;
  };
  const opened = (value: unknown) => {
    const root = string(value, "文件夹");
    if (!roots.has(root)) throw new Error("这个文件夹没有打开");
    return root;
  };

  const piProvider = (endpoint: EndpointConfig, label?: string): PiProvider => {
    const brains = new Map<string, Brain>();
    const brainFor = (model: string) => {
      let found = brains.get(model);
      if (!found) brains.set(model, found = brainForEndpoint(endpoint, model));
      return found;
    };
    return { label, brain: brainForEndpoint(endpoint), brainFor, listModels: async () => {
      // .env 里的接口没存过模型列表，第一次打开菜单时问一次；问不到就只列正在用的
      const models = endpoint.models ?? (endpoint.preset ? undefined : await probeApi(endpoint).catch(() => undefined));
      return modelsForEndpoint({ ...endpoint, models });
    } };
  };
  const startPi = (id: EngineId) => {
    const endpoint = id === "pi" ? settings.llm ?? envLlm ?? undefined : settings.instances[id]?.endpoint;
    const provider = endpoint && piProvider(endpoint, id === "pi" ? undefined : settings.instances[id].name);
    if (id === "pi") llmError = null;
    app.setPi(id, provider);
  };
  for (const id of ["pi", ...Object.keys(settings.instances)]) {
    if (driverOf(id) !== "pi" || (id === "pi" && llmError)) continue;
    try { startPi(id); } catch { /* 设置坏了的服务显示成需要设置 */ }
  }
  for (const id of connections.ids) connections.sync(app, id);

  const signIns = new SignIns({
    changed: () => app.refresh(),
    open: openBrowser,
    signedIn: async (id) => {
      connections.sync(app, id, !app.engineBusy(id));
      await connections.check(app, id);
      if (app.engineFor() === id) void app.prepare();
    },
  });
  const states = () => engineStates(app, connections, settings, signIns, envLlm, llmError);
  /** 登录、接口这些只对另加的实例或外部引擎有意义，编号从界面来，先核对 */
  const native = (value: unknown) => {
    const id = engineId(value);
    if (!connections.ids.includes(id)) throw new Error("没有这个账号");
    return id;
  };
  const added = (value: unknown) => {
    const id = engineId(value);
    if (!settings.instances[id]) throw new Error("没有这个账号或接口");
    return id;
  };
  const idle = (id: EngineId, what: string) => {
    if (app.engineBusy(id)) throw new Error(`正在用它回复，等这一轮结束再${what}`);
  };
  const savedEndpoint = (id: unknown) => id === undefined || id === null ? undefined
    : engineId(id) === "pi" ? settings.llm ?? envLlm ?? undefined : settings.instances[added(id)].endpoint;
  /** 表单变成接口设置；预设服务的地址以目录为准。换了服务，存着的 key 就不能沿用 */
  const readEndpoint = (driver: DriverKind, input: unknown, id: unknown): EndpointConfig => {
    const raw = { ...(input && typeof input === "object" ? input : {}) } as Record<string, unknown>;
    const preset = driver === "pi" ? presetOf(typeof raw.preset === "string" ? raw.preset : undefined) : undefined;
    if (preset) raw.baseUrl = presetBaseUrl(preset.id);
    else delete raw.preset;
    return endpointFrom(raw, savedEndpoint(id));
  };
  const probe = (driver: DriverKind, e: EndpointConfig) =>
    driver === "pi" ? probeApi(e) : probeModels(e, driver === "claude" ? "anthropic" : "openai").then((all) =>
      new URL(e.baseUrl).hostname === "api.openai.com" ? all.filter((m) => /^(gpt-5|o\d|codex)/.test(m)) : all);
  const driverFrom = (value: unknown): DriverKind => {
    const driver = driverOf(String(value));
    if (!driver || driver !== value) throw new Error("没有这种引擎");
    return driver;
  };
  const scan = async () => {
    const result = await connections.scan(app);
    app.refresh();
    return result;
  };
  void loadShellPath().then(scan).catch(() => {});
  app.on((e) => {
    // 一轮失败可能是登录过期了：重新问一次，界面就会给出登录按钮
    if (e.type !== "turn_end" || e.stop !== "error") return;
    const id = app.engineFor();
    if (connections.ids.includes(id)) void connections.check(app, id).then(() => app.refresh(), () => {});
  });

  return {
    actions: {
      ...base,
      awaitingBackingSource(sessionId: unknown) {
        const id=app.getSession(string(sessionId,"会话编号")).id;
        return songs.tasks.current(id)?.phase==="waiting";
      },
      openFolder,
      vaults: () => obsidianVaults(),
      async folder() {
        const folder = currentFolder();
        if (!existsSync(folder)) throw new Error("找不到上次打开的文件夹：" + basename(folder));
        // 只读不写设置：刷新旧文件夹时用户可能正好选了新的，不能把它盖回去
        const root = folderRoot(folder), view = await viewFolder(root);
        roots.add(root);
        return folder === home ? { ...view, local:true, name:"Komo" } : view;
      },
      async openVault(path: unknown) {
        if (!(await obsidianVaults()).some((v) => v.path === path)) throw new Error("Obsidian 里没有这个库");
        return openFolder(path);
      },
      async closeFolder() {
        closeKnowledge();
        settings.update((data) => { delete data.folder; });
        const root = folderRoot(home);
        roots.add(root);
        return { ...await viewFolder(root), local:true, name:"Komo" };
      },
      readNote: (root: unknown, path: unknown) => readNote(opened(root), string(path, "笔记")),
      writeNote(root: unknown, path: unknown, text: unknown, original: unknown) {
        if (typeof text !== "string" || typeof original !== "string") throw new Error("无效的笔记内容");
        return writeNote(opened(root), string(path, "笔记"), text, original);
      },
      createNote: (title: unknown, dir: unknown = "", root: unknown = folderRoot(currentFolder())) => {
        if (typeof dir !== "string") throw new Error("无效的文件夹");
        return createNote(opened(root), string(title, "笔记名"), dir);
      },
      moveFile(root: unknown, path: unknown, dir: unknown) {
        if (typeof dir !== "string") throw new Error("无效的文件夹");
        return moveFile(opened(root), string(path, "文件"), dir);
      },
      async trashFile(root: unknown, path: unknown) {
        const id = randomUUID();
        trashed.set(id, await trashFile(opened(root), string(path, "文件")));
        return id;
      },
      async restoreFile(value: unknown) {
        const id = string(value, "删除记录"), item = trashed.get(id);
        if (!item) throw new Error("没有这条删除记录");
        await restoreFile(item);
        trashed.delete(id);
      },
      noteIcons: namedIcons,
      workInFolder: (sessionId: unknown) => base.setWorkspace(opened(folderRoot(currentFolder())), sessionId),
      enableHindsight: service.enable,
      async setMemoryProvider(value: unknown) {
        if (process.env.KOMO_HINDSIGHT === "1" || (value !== "api" && value !== "codex")) throw Error("无效的记忆来源");
        if (value === "api" && !settings.llm && !envLlm) throw Error("请先配置默认 API");
        if (value === "codex" && !app.engines.codex) throw Error("请先连接默认 Codex 账号");
        if (app.busy) throw Error("请等当前对话完成再切换");
        settings.update(data => { data.memoryProvider = value; });
        app.memoryProvider = value;
        await service.restart();
        app.refresh();
      },
      saveProfile(name: unknown, about: unknown, style: unknown) {
        if (typeof name !== "string" || typeof about !== "string" || typeof style !== "string" ||
          name.length > 60 || about.length > 600 || style.length > 400) throw Error("请检查个人资料长度");
        const profile = {name:name.trim(), about:about.trim(), style:style.trim()};
        settings.update(data => { data.profile = profile; });
        app.profile = profile;
        app.refresh();
      },
      async refreshHindsight() {
        if (!app.hindsight) throw Error("记忆服务尚未连接");
        await app.hindsight.refresh();
        app.refresh();
      },
      async forgetMemory(id: unknown) {
        if (!app.hindsight) throw Error("记忆服务尚未连接");
        await app.hindsight.forget([string(id, "记忆编号")]);
        app.refresh();
      },
      ...songActions(songs.studio, app),
      deskReply: songs.desk.reply,
      /** 视频不复制进附件，直接开始扒；别的文件照常附加 */
      attach(paths: unknown, sessionId: unknown) {
        const files = Array.isArray(paths) ? paths : [], videos = files.filter((p) => typeof p === "string" && isMedia(p));
        const rest = files.filter((p) => !videos.includes(p));
        const attached = rest.length || !videos.length ? base.attach(rest.length ? rest : paths, sessionId) : [];
        const session = app.getSession(string(sessionId, "会话编号")).id;
        return { files: attached, songs: videos.map((path) => songs.studio.add({ path }, session)) };
      },
      setEngine(value: unknown, sessionId?: unknown) {
        const id = engineId(value);
        const state = states().find((engine) => engine.id === id);
        if (state && !state.available) {
          throw new Error(state.state === "setup" ? `${state.label} 还没设置好，请先在设置里填接口`
            : state.state === "signed-out" ? `${state.label} 还没登录` : `${state.label} 不可用`);
        }
        return base.setEngine(value, sessionId);
      },
      aiPresets: () => presetViews(),
      aiSignIn(value: unknown, device?: unknown) {
        const id = native(value);
        if (settings.instances[id]?.kind === "endpoint") throw new Error("接口用自己的 key，不需要登录");
        idle(id, "登录");
        signIns.start(connections.target(id), { device: device === true });
      },
      aiSignInCode: (value: unknown, code: unknown) => signIns.submitCode(native(value), code),
      aiSignInCancel: (value: unknown) => signIns.cancel(native(value)),
      async aiSignOut(value: unknown) {
        const id = native(value);
        idle(id, "退出");
        try { await signIns.signOut(connections.target(id)); }
        finally {
          connections.sync(app, id, true);
          await connections.check(app, id);
          app.refresh();
        }
      },
      /** 加一个账号：只建目录和名字，登录还是走 aiSignIn */
      async aiAddAccount(value: unknown, input: unknown) {
        const driver = driverFrom(value);
        if (driver === "pi") throw new Error("Komo (pi-based) 没有账号，请添加 API 服务");
        const { name, home } = (input ?? {}) as Record<string, unknown>;
        connections.target(driver);
        const id = newInstanceId(driver);
        const config = { kind: "account" as const, name: instanceName(name), home: accountHome(driver, id, settings.instances, join(userData, "accounts"), home) };
        settings.update((data) => { data.instances = { ...data.instances, [id]: config }; });
        await connections.check(app, id);
        app.refresh();
        return id;
      },
      aiProbeEndpoint(value: unknown, input: unknown, id?: unknown) {
        const driver = driverFrom(value);
        return probe(driver, readEndpoint(driver, input, id));
      },
      async aiSaveEndpoint(value: unknown, input: unknown, previous?: unknown) {
        const driver = driverFrom(value);
        const endpoint = readEndpoint(driver, input, previous);
        const id = previous === undefined || previous === null ? newInstanceId(driver) : engineId(previous);
        if (driverOf(id) !== driver) throw new Error("类型不能改，请新加一个");
        idle(id, "修改");
        const name = id === "pi" ? "" : instanceName((input as Record<string, unknown>)?.name);
        let note: string | null = null;
        if (!endpoint.models?.length) {
          try { endpoint.models = await probe(driver, endpoint); }
          catch (error) { note = error instanceof Error ? error.message : String(error); }
        }
        if (!endpoint.model && driver === "pi") throw new Error("请选择或填写模型");
        if (!endpoint.model && !endpoint.models?.length) throw new Error(`没能取到模型列表（${note ?? "接口返回空列表"}），请直接填写模型编号`);
        if (driver === "pi") brainForEndpoint(endpoint);
        settings.update((data) => {
          if (id === "pi") data.llm = { ...endpoint, model: endpoint.model! };
          else data.instances = {
            ...data.instances,
            [id]: driver === "pi" ? { kind: "api", name, endpoint }
              : { kind: "endpoint", name, home: data.instances?.[id]?.home ?? join(userData, "accounts", id), endpoint },
          };
        });
        if (driver === "pi") { startPi(id); if (id === "pi" && app.memoryProvider === "api") await service.restart(); }
        else await connections.check(app, id);
        app.refresh();
        return { id, note };
      },
      async aiRefreshModels(value: unknown) {
        const id = engineId(value);
        const endpoint = savedEndpoint(id);
        if (!endpoint) throw new Error("这个引擎没有接口设置");
        const models = await probe(driverOf(id)!, endpoint);
        if (!models.length) throw new Error("接口返回空列表，保留原来的");
        settings.update((data) => {
          if (id === "pi") data.llm = { ...endpoint, models, model: endpoint.model! };
          else data.instances![id].endpoint = { ...endpoint, models };
        });
        if (!app.engineBusy(id)) {
          if (driverOf(id) === "pi") startPi(id);
          else connections.sync(app, id);
        }
        app.refresh();
        return models.length;
      },
      async aiRename(value: unknown, name: unknown) {
        const id = added(value);
        idle(id, "改名");
        const next = instanceName(name);
        settings.update((data) => { data.instances![id].name = next; });
        if (driverOf(id) === "pi") startPi(id);
        else connections.sync(app, id);
        app.refresh();
      },
      /** 只从 komo 里去掉；账号的登录目录留着，删登录要先退出 */
      aiRemove(value: unknown) {
        const id = engineId(value);
        idle(id, "移除");
        if (id === "pi") {
          settings.update((data) => { delete data.llm; });
          startPi("pi");
          void service.restart();
        } else {
          added(id);
          signIns.cancel(id);
          settings.update((data) => { delete data.instances![id]; data.hidden = data.hidden?.filter((x) => x !== id); });
          if (driverOf(id) === "pi") app.setPi(id, undefined);
          else connections.forget(app, id);
        }
        app.refresh();
      },
      aiHide(value: unknown, hide: unknown) {
        const id = engineId(value);
        if (typeof hide !== "boolean") throw new Error("无效的开关");
        settings.update((data) => { data.hidden = [...(data.hidden ?? []).filter((x) => x !== id), ...(hide ? [id] : [])]; });
        app.refresh();
      },
      async mcpSave(name: unknown, input: unknown, previous?: unknown) {
        if (typeof name !== "string" || !input || typeof input !== "object") throw new Error("无效的 MCP 配置");
        await mcp.save(name.trim(), input as McpServerInput, typeof previous === "string" && previous ? previous : undefined);
      },
      setDefaultWorkspace(path: unknown) {
        const chosen = app.setDefaultWorkspace(path === null ? null : path);
        settings.update((data) => { if (chosen) data.workspace = chosen; else delete data.workspace; });
        return chosen ?? null;
      },
      mcpRemove: (name: unknown) => mcp.remove(String(name)),
      mcpSetEnabled(name: unknown, enabled: unknown) {
        if (typeof enabled !== "boolean") throw new Error("无效的开关");
        mcp.setEnabled(String(name), enabled);
      },
      mcpReconnect: (name: unknown) => mcp.reconnect(String(name)),
      mcpPreset(preset: unknown, options?: unknown) {
        if (!["notion", "github", "gmail", "google-calendar", "google-drive", "obsidian"].includes(String(preset))) throw new Error("没有这个预设");
        return mcp.addPreset(preset as McpPreset, (options && typeof options === "object" ? options : {}) as Parameters<McpManager["addPreset"]>[1]);
      },
      /** GitHub：有现成的 token（GITHUB_TOKEN、本机 gh）就直接连；没有就开始设备码登录，把码交给界面 */
      async githubLoginStart() {
        githubLogin?.cancel();
        githubLogin = undefined;
        try { await mcp.addPreset("github"); return { connected: true }; } catch (error) {
          if (!(error instanceof MissingGithubToken)) throw error;
        }
        const route = await resolveProxy?.("https://github.com/login/device/code").catch(() => "");
        githubLogin = githubDeviceLogin(join(app.dataDir, "github"), route);
        const code = await githubLogin.code;
        openBrowser(code.url);
        return code;
      },
      async githubLoginWait() {
        const login = githubLogin;
        if (!login) throw new Error("没有进行中的 GitHub 登录");
        try { await mcp.addPreset("github", { token: await login.done }); } finally { if (githubLogin === login) githubLogin = undefined; }
      },
      githubLoginCancel: () => { githubLogin?.cancel(); githubLogin = undefined; },
      mcpSignIn: (name: unknown) => mcp.signIn(String(name)),
      mcpSignOut: (name: unknown) => mcp.signOut(String(name)),
      mcpTest(name: unknown, input?: unknown, previous?: unknown) {
        if (input !== undefined && input !== null && typeof input !== "object") throw new Error("无效的 MCP 配置");
        return mcp.test(typeof name === "string" ? name.trim() : "", (input ?? undefined) as McpServerInput | undefined, typeof previous === "string" && previous ? previous : undefined);
      },
    },
    snapshot: (shownId?: string) => ({
      ...conversations.snapshot({ traceBase, traceUp, skipHistory: shownId === conversations.selectedId }),
      engines: states(),
      mcp: mcp.list(),
      googleReady: !!process.env.GOOGLE_CLIENT_ID,
    }),
    scanCodingAgents: scan,
    async chooseCodingAgent(id: NativeDriver, path: string | null) {
      await connections.choose(app, id, path);
      await scan();
    },
    on: conversations.on.bind(conversations),
    onSong: songs.on,
    mediaExtensions,
    songPath: (id: string) => songs.studio.get(id)?.video.state === "done" ? songs.studio.path(id, "video.mp4") : undefined,
    songText: (id: string) => songs.studio.text(id),
    songTitle: (id: string) => songs.studio.get(id)?.title,
    songRemove: (id: string) => songs.studio.remove(id),
    async run() {
      // Restored messages can start before the window receives the first tool list.
      if (app.turns?.pending().some((row) => driverOf(row.engine) === "pi")) await initialTools;
      if (!app.inbox.isClosed) await conversations.run();
    },
    /** 退出前看一眼：在不在回答，是不是停着等人确认 */
    working: () => ({ busy: app.busy, waiting: app.pendingApprovals.length > 0 }),
    async close() {
      closeKnowledge();
      githubLogin?.cancel();
      signIns.close();
      songs.close();
      service.stop();
      app.shutdown();
      await mcp.close();
      await shutdownTracing();
    },
  };
}
