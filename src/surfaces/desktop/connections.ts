/** 桌面版的外部引擎：找程序、查版本和登录，按设置里的实例建引擎。程序路径是每个驱动一份，账号和接口是每个实例一份 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import type { App } from "../../runtime/app.js";
import { driverOf, ENGINE_LABELS, type EngineId } from "../../shared/engine-id.js";
import { nativeDrivers, nativeEngine, nativeEnginePath, type EnginePaths } from "../../engines/index.js";
import { cliEnvironment, instanceEnv, type InstanceConfig, type InstanceMap, type NativeDriver } from "../../engines/instances.js";
import { readAccount, type Account, type CliTarget } from "../../engines/sign-in.js";
import { executable } from "../../engines/transport.js";

function readPaths(file: string): EnginePaths {
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    return Object.fromEntries(nativeDrivers.flatMap((id) =>
      typeof stored?.[id] === "string" && isAbsolute(stored[id]) ? [[id, stored[id]]] : []));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("无法读取桌面引擎设置");
    return {};
  }
}

const version = (driver: NativeDriver, path: string) => new Promise<{ ok: boolean; version: string | null }>((resolve) => {
  const child = execFile(path, ["--version"], { env: cliEnvironment(driver), timeout: 4000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true },
    (error, stdout, stderr) => resolve({ ok: !error, version: `${stdout}\n${stderr}`.match(/\b\d+\.\d+\.\d+(?:[-+][\w.]+)?\b/)?.[0] ?? null }));
  child.stdin?.end();
});

export interface EngineScan extends Partial<Account> {
  id: EngineId;
  path: string | null;
  manual: boolean;
  state: "missing" | "failed" | "ready";
  version?: string | null;
}

export class DesktopConnections {
  readonly paths: EnginePaths;
  /** 最近一次检测的结果；还没检测过就是空的 */
  last = new Map<EngineId, EngineScan>();
  /** 每个引擎是按什么建的；没变就不重建，免得打断正在跑的一轮 */
  private readonly built = new Map<EngineId, string>();

  constructor(private readonly file: string, private readonly instances: () => InstanceMap = () => ({})) { this.paths = readPaths(file); }

  get ids(): EngineId[] {
    const added = Object.keys(this.instances()).filter((id) => driverOf(id) !== "pi");
    return nativeDrivers.flatMap((driver) => [driver, ...added.filter((id) => driverOf(id) === driver)]);
  }

  private config(id: EngineId): InstanceConfig | undefined { return this.instances()[id]; }

  target(id: EngineId): CliTarget {
    const driver = driverOf(id) as NativeDriver;
    const path = nativeEnginePath(driver, this.paths);
    if (!path) throw new Error(`没找到 ${ENGINE_LABELS[driver]}，请先安装`);
    return { id, path, env: instanceEnv(id, this.config(id)) };
  }

  /** 按现在的设置建引擎；force 在登录、退出之后用，旧进程还拿着旧账号 */
  sync(app: App, id: EngineId, force = false) {
    const path = nativeEnginePath(driverOf(id) as NativeDriver, this.paths);
    const key = JSON.stringify([path ?? null, this.config(id) ?? null]);
    if (!force && this.built.get(id) === key && !!app.engines[id] === !!path) return path;
    this.built.set(id, key);
    app.setInstance(id, path ? nativeEngine(id, path, this.config(id)) : undefined);
    return path;
  }

  forget(app: App, id: EngineId) {
    this.built.delete(id);
    this.last.delete(id);
    app.setInstance(id, undefined);
  }

  async check(app: App, id: EngineId, known?: Awaited<ReturnType<typeof version>>): Promise<EngineScan> {
    const driver = driverOf(id) as NativeDriver;
    const path = this.sync(app, id);
    const base = { id, path: path ?? this.paths[driver] ?? null, manual: !!this.paths[driver] };
    const look = async (): Promise<EngineScan> => {
      if (!path) return { ...base, state: "missing" };
      const v = known ?? await version(driver, path);
      if (!v.ok) return { ...base, state: "failed" };
      // 接口用自己的 key，没有登录这回事
      const account = this.config(id)?.kind === "endpoint" ? { login: "signed-in" as const, method: "api-key" as const } : await readAccount({ id, path, env: instanceEnv(id, this.config(id)) });
      return { ...base, state: "ready", version: v.version, ...account };
    };
    const result = await look();
    if (this.ids.includes(id)) this.last.set(id, result);
    return result;
  }

  async scan(app: App): Promise<EngineScan[]> {
    const ids = this.ids;
    const versions = new Map(await Promise.all(nativeDrivers.map(async (driver) => {
      const path = nativeEnginePath(driver, this.paths);
      return [driver, path ? await version(driver, path) : undefined] as const;
    })));
    return Promise.all(ids.map((id) => this.check(app, id, versions.get(driverOf(id) as NativeDriver))));
  }

  async choose(app: App, driver: NativeDriver, path: string | null) {
    if (path && (!isAbsolute(path) || !executable(path))) throw new Error("请选择可执行的 CLI 文件");
    if (path && !(await version(driver, path)).ok) throw new Error("所选 CLI 无法启动");
    const next = { ...this.paths };
    if (path) next[driver] = path;
    else delete next[driver];
    const temporary = `${this.file}.tmp`;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    renameSync(temporary, this.file);
    if (path) this.paths[driver] = path;
    else delete this.paths[driver];
    for (const id of this.ids) if (driverOf(id) === driver) this.sync(app, id);
  }
}
