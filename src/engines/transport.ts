import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export const executable = (command: string) => {
  const candidates = /[/\\]/.test(command)
    ? [command]
    : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  return candidates.find((path) => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
  });
};

// The transports speak JSON. Drivers decode fields at the protocol boundary.
export type Frame = Record<string, any>;

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const commonEnv = ["PATH", "HOME", "USERPROFILE", "USER", "LOGNAME", "SHELL", "SystemRoot", "TMPDIR", "TMP", "TEMP",
  "LANG", "LC_ALL", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
  "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"];

export function engineEnvironment(authEnv: readonly string[]) {
  return Object.fromEntries([...commonEnv, ...authEnv].flatMap((key) =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]]));
}

export function spawnEngine(command: string, args: string[], cwd: string, authEnv: readonly string[], receive: (frame: Frame) => void, signal?: AbortSignal, extraEnv?: NodeJS.ProcessEnv) {
  signal?.throwIfAborted();
  const env = engineEnvironment(authEnv);
  const child = spawn(command, args, { cwd, env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  let launchError: Error | undefined;
  let protocolError: Error | undefined;
  let exhausted = false;
  let stoppage: NodeJS.Timeout | undefined;
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  child.stderr.resume();
  child.stdin.on("error", () => {});
  child.on("error", (error) => { launchError = error; });

  const stop = () => {
    if (exhausted || stoppage) return;
    child.stdin.end();
    child.kill("SIGTERM");
    stoppage = setTimeout(() => child.kill("SIGKILL"), 2000);
    stoppage.unref();
  };

  function read(line: string) {
    if (!line.trim() || protocolError) return;
    try {
      const data: unknown = JSON.parse(line);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("引擎返回了无效的 JSON 消息");
      receive(data as Frame);
    } catch {
      protocolError = new Error("引擎返回了无法解析的协议消息");
      stop();
    }
  }
  child.stdout.on("data", (chunk: Buffer) => {
    if (protocolError) return;
    buffer += decoder.write(chunk);
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      read(line);
    }
    if (buffer.length > 16_000_000) {
      protocolError = new Error("引擎协议消息超过大小限制");
      stop();
    }
  });
  child.stdout.on("end", () => read(buffer + decoder.end()));
  signal?.addEventListener("abort", stop, { once: true });

  const closed = new Promise<Error>((resolve) => {
    child.once("close", (code, killedBy) => {
      exhausted = true;
      if (stoppage) clearTimeout(stoppage);
      signal?.removeEventListener("abort", stop);
      resolve(protocolError ?? launchError ?? new Error(`引擎连接已退出（${killedBy ?? code ?? "unknown"}）`));
    });
  });

  return {
    closed,
    send(frame: Frame) {
      if (exhausted || child.stdin.destroyed || child.stdin.writableEnded) return false;
      child.stdin.write(JSON.stringify(frame) + "\n");
      return true;
    },
    stop,
  };
}
