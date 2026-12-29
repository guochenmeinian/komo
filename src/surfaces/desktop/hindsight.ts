import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO } from "../../shared/paths.js";
import { Hindsight } from "../../runtime/hindsight.js";
import type { App } from "../../runtime/app.js";

export function launchHindsight(test = false, managed = false) {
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
    HINDSIGHT_API_EMBEDDINGS_LOCAL_MODEL:"BAAI/bge-small-zh-v1.5",
    HINDSIGHT_API_RERANKER_PROVIDER:"rrf",
    ...Object.fromEntries(Object.entries(env).filter(([k]) => /^(HINDSIGHT_API_|HF_|HTTPS?_PROXY$|NO_PROXY$|HOME$|PATH$|TMPDIR$|LANG$)/.test(k))),
    HINDSIGHT_API_HOST:"127.0.0.1",
    HINDSIGHT_API_PORT:test ? "18888" : "8888",
    HINDSIGHT_API_DATABASE_URL:test ? "pg0://komo-test" : "pg0://komo",
    HINDSIGHT_API_MCP_ENABLED:"false",
    HF_HUB_DISABLE_TELEMETRY:"1",
    PYTHON_DOTENV_DISABLED:"1",
  };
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

export function memoryService(app: App, userData: string) {
  const flag = resolve(userData,"hindsight.enabled");
  let child: ChildProcess | undefined;
  function stop() {
    app.hindsight?.close();
    app.hindsight = undefined;
    child?.kill();
    child = undefined;
  }
  function start() {
    if (child) return;
    const instance = child = launchHindsight(false,true);
    app.memoryService = "正在加载本机模型…";
    let tail = "";
    instance.stderr!.on("data", chunk => {
      if (instance !== child || app.hindsight) return;
      tail = (tail + chunk.toString()).slice(-1500);
      if (!tail.includes("Uvicorn running on http://127.0.0.1:8888")) return;
      app.hindsight = new Hindsight("http://127.0.0.1:8888", process.env.KOMO_HINDSIGHT_BANK || "komo", process.env.HINDSIGHT_API_KEY);
      app.memoryService = "已启动";
      app.refresh();
    });
    function failed() {
      if (child !== instance) return;
      stop();
      app.memoryService = "服务未启动，请检查模型配置和 8888 端口";
      app.refresh();
    }
    instance.once("error",failed);
    instance.once("exit",failed);
  }
  if (!app.hindsight && existsSync(flag)) {
    try { start(); } catch { app.memoryService = "请检查 Hindsight 安装和模型配置"; }
  }
  return {
    stop,
    enable(enabled: unknown) {
      if (process.env.KOMO_HINDSIGHT === "1" || typeof enabled !== "boolean") throw Error("请检查外部服务配置");
      if (enabled) {
        start();
        writeFileSync(flag,"1",{mode:0o600});
      } else {
        rmSync(flag,{force:true});
        stop();
        app.memoryService = undefined;
      }
      app.refresh();
    },
  };
}
