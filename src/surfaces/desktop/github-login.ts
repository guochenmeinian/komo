/**
 * GitHub 一键登录，照 OpenMausBot server/github/sign-in.ts：用 GitHub CLI 的设备码登录（在 github.com/login/device 输入
 * 8 位码），谁都不用注册 OAuth 应用。gh 的配置放在 Komo 自己的 GH_CONFIG_DIR 里，不动这台电脑上 gh 已有的登录。
 * GitHub 的 MCP 授权服务器没有动态注册，所以没法像 Notion 那样走浏览器 OAuth。
 */
import { execFile, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { engineEnvironment } from "../../engines/transport.js";

export interface DeviceCode { code: string; url: string }

/** gh 不会自动读取 macOS 的系统代理。只取系统为 GitHub 选的第一条路由，保留显式环境变量。 */
export function githubProxy(route: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.HTTPS_PROXY || env.https_proxy) return undefined;
  const first = route.split(";")[0].trim();
  const match = /^(PROXY|HTTPS|SOCKS5) (\[[a-f0-9:]+\]|[\w.-]+):(\d+)$/i.exec(first);
  if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) return undefined;
  const scheme = match[1].toUpperCase() === "PROXY" ? "http" : match[1].toLowerCase();
  return `${scheme}://${match[2]}:${match[3]}`;
}

/** gh 2.40 起的 auth login 参数；--clipboard=false 不碰剪贴板，--insecure-storage 把 token 存在 GH_CONFIG_DIR 里而不是钥匙串 */
const LOGIN_ARGS = ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--clipboard=false", "--insecure-storage"];
const CODE = /one-time code(?: \(|: )([A-Z0-9]{4}-[A-Z0-9]{4})\b/i;
const NO_CODE_MS = 60_000, LOGIN_MS = 15 * 60_000;

/** 开始登录：code 一出来就给界面看；done 在你输完码后给 token */
export function githubDeviceLogin(configDir: string, route = ""): { code: Promise<DeviceCode>; done: Promise<string>; cancel: () => void } {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const proxy = githubProxy(route);
  const env = {
    ...engineEnvironment(["GH_BROWSER"]), GH_CONFIG_DIR: configDir, GH_NO_UPDATE_NOTIFIER: "1",
    ...(proxy && { HTTPS_PROXY: proxy }),
    // 桌面端收到设备码后自己打开登录页。
    ...(process.platform === "darwin" && { GH_BROWSER: "/usr/bin/true" }),
  };
  const child = spawn("gh", LOGIN_ARGS, { env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "", gotCode!: (c: DeviceCode) => void, noCode!: (e: Error) => void;
  const code = new Promise<DeviceCode>((resolve, reject) => { gotCode = resolve; noCode = reject; });
  const read = (chunk: Buffer) => {
    output += chunk.toString();
    const m = CODE.exec(output);
    if (m) {
      clearTimeout(codeTimer);
      gotCode({ code: m[1].toUpperCase(), url: "https://github.com/login/device" });
    }
    else if (/Press Enter/i.test(output)) child.stdin.write("\n");
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  const timer = setTimeout(() => child.kill(), LOGIN_MS);
  const codeTimer = setTimeout(() => { noCode(new Error("获取 GitHub 登录码超时，请检查网络后重试")); child.kill(); }, NO_CODE_MS);
  const done = new Promise<string>((resolve, reject) => {
    child.on("error", (e: NodeJS.ErrnoException) => {
      const err = e.code === "ENOENT" ? new Error("需要 GitHub CLI：在终端运行 brew install gh，装好后再点一次") : e;
      noCode(err); reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer); clearTimeout(codeTimer);
      if (status !== 0) {
        const err = new Error(/expired/i.test(output) ? "登录码过期了，再点一次" : `GitHub 登录没有完成${output.trim() ? `：${output.trim().split("\n").at(-1)}` : ""}`);
        noCode(err); return reject(err);
      }
      execFile("gh", ["auth", "token", "--hostname", "github.com"], { env, timeout: 10_000 }, (error, stdout) => {
        const token = stdout.trim();
        if (error || !token) reject(new Error("登录成功了，但读不到 token"));
        else resolve(token);
      });
    });
  });
  done.catch(() => {});
  code.catch(() => {});
  return { code, done, cancel: () => child.kill() };
}
