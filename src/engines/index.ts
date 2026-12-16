import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "../shared/paths.js";
import { driverOf, ENGINE_LABELS, type EngineId } from "../shared/engine-id.js";
import { claudeDriver } from "./claude.js";
import { codexDriver } from "./codex.js";
import type { ProviderInstance } from "./contract.js";
import { instanceEnv, type InstanceConfig, type NativeDriver } from "./instances.js";
import { executable } from "../shared/executable.js";

const binaries: Record<NativeDriver, { bin: string; env: string }> = {
  codex: { bin: "codex", env: "KOMO_CODEX_BIN" },
  claude: { bin: "claude", env: "KOMO_CLAUDE_BIN" },
};
export type EnginePaths = Partial<Record<NativeDriver, string>>;
export const nativeDrivers = Object.keys(binaries) as NativeDriver[];

/** 一个驱动的所有实例用同一个程序，账号不同只是登录目录不同 */
export function nativeEnginePath(driver: NativeDriver, overrides: EnginePaths = {}) {
  const { bin, env } = binaries[driver];
  return executable(overrides[driver] || process.env[env] || bin);
}

export function nativeEngine(id: EngineId, command: string, config?: InstanceConfig): ProviderInstance {
  const driver = driverOf(id) as NativeDriver;
  const env = instanceEnv(id, config);
  if (config?.home) mkdirSync(config.home, { recursive: true, mode: 0o700 });
  const common = { id, label: config?.name ?? ENGINE_LABELS[driver], command, env, endpoint: config?.endpoint };
  return driver === "codex"
    ? codexDriver.create({ ...common, model: config ? config.endpoint?.model : process.env.KOMO_CODEX_MODEL || undefined, home: env ? undefined : join(dataDir(), "codex-home") })
    : claudeDriver.create(common);
}

/** 装好的外部引擎；Pi 由 App 按模型配置自己建（它的工具跟着 App 的 MCP 连接变） */
export function createEngines(paths: EnginePaths = {}): Partial<Record<EngineId, ProviderInstance>> {
  return Object.fromEntries(nativeDrivers.flatMap((id) => {
    const path = nativeEnginePath(id, paths);
    return path ? [[id, nativeEngine(id, path)]] : [];
  }));
}
