import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO } from "../../shared/paths.js";
import { codexMemoryModel } from "../../runtime/turn-memory.js";
import { Hindsight } from "../../runtime/hindsight.js";
import { llmConfigFromEnv, type LlmConfig } from "../../harness/model.js";
import type { App } from "../../runtime/app.js";

export function launchHindsight(test = false, managed = false, shared?: LlmConfig | 'codex') {
  const api = resolve(REPO, "data/.hindsight-env/bin/hindsight-api");
  if (!existsSync(api)) throw Error("请先运行 npm run hindsight:install");
  const env = process.env;

  const cwd = resolve(REPO, test ? "test/.tmp-hindsight" : "data/hindsight");
  mkdirSync(cwd, {recursive:true, mode:0o700});
  const config: NodeJS.ProcessEnv = {
    HINDSIGHT_API_LLM_PROVIDER:"openai",
    HINDSIGHT_API_LLM_MODEL:env.KOMO_MODEL || env.LLM_MODEL,
    HINDSIGHT_API_LLM_BASE_URL:env.LLM_BASE_URL,
    HINDSIGHT_API_LLM_API_KEY:env.LLM_API_KEY,
    HINDSIGHT_API_EMBEDDINGS_LOCAL_MODEL:"BAAI/bge-m3",
    HINDSIGHT_API_RERANKER_PROVIDER:"rrf",
    HINDSIGHT_API_ENABLE_SESSIONS:"true",
    HINDSIGHT_API_SESSION_SAVE_EVERY_TURNS:"4",
    HINDSIGHT_API_SESSION_IDLE_MS:"60000",
    ...Object.fromEntries(Object.entries(env).filter(([k]) => /^(HINDSIGHT_API_|HF_|HTTPS?_PROXY$|NO_PROXY$|HOME$|PATH$|TMPDIR$|LANG$)/.test(k))),
    HINDSIGHT_API_HOST:"127.0.0.1",
    HINDSIGHT_API_PORT:test ? "18888" : "8888",
    HINDSIGHT_API_DATABASE_URL:test ? "pg0://komo-test" : "pg0://komo",
    HINDSIGHT_API_MCP_ENABLED:"false",
    HF_HUB_DISABLE_TELEMETRY:"1",
    PYTHON_DOTENV_DISABLED:"1",
  };
  if (shared === "codex" || (!shared && env.KOMO_MEMORY_PROVIDER === "codex")) {
    // Use Hindsight's built-in provider. Never pass Pi credentials or per-operation overrides.
    for (const key of Object.keys(config)) {
      if (key.startsWith("HINDSIGHT_API_") && key.includes("LLM_")) delete config[key];
    }
    config.HINDSIGHT_API_LLM_PROVIDER = "openai-codex";
    config.HINDSIGHT_API_LLM_MODEL = codexMemoryModel();
    if (env.CODEX_HOME) config.HINDSIGHT_API_LLM_CODEX_HOME = env.CODEX_HOME;
  } else if (shared) {
    config.HINDSIGHT_API_LLM_PROVIDER = "openai";
    config.HINDSIGHT_API_LLM_MODEL = shared.model;
    config.HINDSIGHT_API_LLM_BASE_URL = shared.baseUrl;
    config.HINDSIGHT_API_LLM_API_KEY = shared.apiKey;
  }
  if (test) {
    config.HINDSIGHT_API_LLM_PROVIDER = "mock";
    config.HINDSIGHT_API_LLM_MODEL = "mock-model";
    delete config.HINDSIGHT_API_LLM_API_KEY;
    delete config.HINDSIGHT_API_LLM_BASE_URL;
  }
  if (config.HINDSIGHT_API_LLM_PROVIDER === "openai" && (!config.HINDSIGHT_API_LLM_API_KEY || !config.HINDSIGHT_API_LLM_MODEL)) {
    throw Error("请配置 HINDSIGHT_API_LLM_API_KEY 和 HINDSIGHT_API_LLM_MODEL");
  }
  return spawn(api, [], {cwd, env:config, stdio:managed ? ["ignore","ignore","pipe"] : "inherit"});
}

export function memoryService(app: App, userData: string, model: () => LlmConfig | null = llmConfigFromEnv) {
  const flag = resolve(userData,"hindsight.disabled");
  let child: ChildProcess | undefined;
  let closing = Promise.resolve();
  let generation = 0;
  function stop() {
    generation++;
    if (child && child.exitCode === null && child.signalCode === null) {
      const old = child;
      closing = new Promise<void>(resolve => old.once("exit", () => resolve()));
    }
    app.hindsight?.close();
    app.hindsight = undefined;
    child?.kill();
    child = undefined;
  }
  function start() {
    if (child) return;
    const shared = app.memoryProvider === "codex" ? "codex" : model();
    if (!shared) throw Error("请选择 Codex 登录账号，或配置默认 API");
    const instance = child = launchHindsight(false,true,shared);
    app.memoryService = "正在加载本机模型…";
    let tail = "";
    instance.stderr!.on("data", chunk => {
      if (instance !== child || app.hindsight) return;
      tail = (tail + chunk.toString()).slice(-1500);
      if (!tail.includes("Uvicorn running on http://127.0.0.1:8888")) return;
      app.hindsight = new Hindsight("http://127.0.0.1:8888", app.memoryBank, process.env.HINDSIGHT_API_KEY);
      app.memoryService = "已启动";
      void app.hindsight.refresh().then(() => app.refresh()).catch(() => {});
      app.flushMemories();
      app.refresh();
    });
    function failed() {
      if (child !== instance) return;
      stop();
      app.memoryService = shared === "codex" ? "请检查 Codex 登录和 8888 端口" : "服务未启动，请检查模型配置和 8888 端口";
      app.refresh();
    }
    instance.once("error",failed);
    instance.once("exit",failed);
  }
  const external = process.env.KOMO_HINDSIGHT === "1";
  async function restart() {
    if (external) return;
    stop();
    app.memoryService = undefined;
    if (existsSync(flag) || process.env.KOMO_HINDSIGHT === "0" || !app.extract) return;
    const ticket = generation;
    await closing;
    if (ticket !== generation) return;
    try { start(); } catch (err) { app.memoryService = err instanceof Error ? err.message : "请检查 Hindsight 配置"; }
    app.refresh();
  }
  void restart();
  return {
    stop, restart,
    enable(enabled: unknown) {
      if (process.env.KOMO_HINDSIGHT === "1" || typeof enabled !== "boolean") throw Error("请检查外部服务配置");
      if (!app.extract || process.env.KOMO_HINDSIGHT === "0") throw Error("环境变量已禁用记忆");
      if (enabled) rmSync(flag,{force:true});
      else writeFileSync(flag,"1",{mode:0o600});
      return restart().then(() => app.refresh());
    },
  };
}
