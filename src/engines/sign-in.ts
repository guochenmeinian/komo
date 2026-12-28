/**
 * 在 komo 里登录、退出 Claude Code 和 Codex。照 OpenMausBot 的 claude-login-auth.ts、codex-identity.ts（Apache-2.0）：
 * 登录由原版 CLI 自己完成，komo 只看它给的链接和结果，不碰密码，也不读它存的凭据。
 *
 *   Claude  `claude auth login` 自己打开浏览器并等回调；浏览器没回来时，把页面上的授权码贴进来，写进它的 stdin
 *   Codex   `codex app-server` 的 account/login/start 给出 OpenAI 的链接，登录完它发 account/login/completed
 *   确认    退出码不算数，最后都再问一次 CLI「登录了没有」
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { driverOf, type EngineId } from "../shared/engine-id.js";
import { AUTH_ENV, cliEnvironment } from "./instances.js";
import { deferred, spawnEngine, type Frame } from "./transport.js";

export type LoginStatus = "signed-in" | "signed-out" | "unknown";
export interface Account { login: LoginStatus; email?: string; plan?: string; method?: "subscription" | "api-key" }
export interface CliTarget { id: EngineId; path: string; env?: Record<string, string> }

export interface SignInView {
  phase: "starting" | "waiting" | "checking" | "failed";
  /** 浏览器没自动打开时用的链接 */
  url?: string;
  /** 设备码登录：在网页上输入的码 */
  userCode?: string;
  /** 可以把网页上的授权码贴回来（Claude） */
  acceptsCode?: boolean;
  message?: string;
}

const LIFETIME_MS = 15 * 60_000;
const START_MS = 30_000;
const HOSTS = { claude: ["claude.com", "claude.ai", "console.anthropic.com", "platform.claude.com"], codex: ["auth.openai.com", "chatgpt.com"] };

/** 只认官方登录页的链接，CLI 输出里别的网址不给人点 */
export function signInLink(driver: "claude" | "codex", value: unknown): string | undefined {
  try {
    const url = new URL(String(value));
    const host = url.hostname.toLowerCase();
    if (url.protocol === "https:" && !url.username && !url.password && HOSTS[driver].some((h) => host === h || host.endsWith(`.${h}`))) return url.href;
  } catch { /* 不是链接 */ }
}

/** Claude 网页上给的授权码；邮件里那种几位纯数字的登录码要填在网页上，不是这里 */
export function claudeCode(value: unknown): string {
  const code = typeof value === "string" ? value.trim() : "";
  if (/^\d{1,8}$/.test(code)) throw new Error("这是邮件里的登录码，请填在 Claude 的网页上；这里要贴的是点完 Authorize 之后页面显示的那串长码");
  if (!/^[A-Za-z0-9_\-#.:]{8,1024}$/.test(code)) throw new Error("这不像 Claude 页面上的授权码，请完整复制一遍");
  return code;
}

function run(target: CliTarget, args: string[], timeout = 8000) {
  return new Promise<{ code: number | null; stdout: string; all: string }>((resolve) => {
    const child = execFile(target.path, args, {
      cwd: homedir(), env: cliEnvironment(target.id, target.env), timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true,
    }, (error, stdout, stderr) => {
      const code = !error ? 0 : typeof error.code === "number" ? error.code : null;
      resolve({ code, stdout, all: `${stdout}\n${stderr}` });
    });
    child.stdin?.end();
  });
}

const text = (v: unknown) => typeof v === "string" && v.length <= 254 && !/[\p{Cc}\p{Cf}]/u.test(v) && v ? v : undefined;

/** 起一个 Codex app-server 问几句话；不开会话 */
async function codexServer<T>(target: CliTarget, talk: (ask: (method: string, params: Frame, ms?: number) => Promise<Frame>, on: (fn: (m: Frame) => void) => void, closed: Promise<Error>) => Promise<T>): Promise<T> {
  const waits = new Map<number, (m: Frame) => void>();
  let listener: ((m: Frame) => void) | undefined;
  let n = 0;
  const wire = spawnEngine(target.path, ["app-server"], homedir(), target.env ? [] : AUTH_ENV.codex, (m) => {
    if (m.method) listener?.(m);
    else if (typeof m.id === "number") waits.get(m.id)?.(m);
  }, undefined, target.env);
  const ask = async (method: string, params: Frame, ms = 8000) => {
    const id = ++n;
    const reply = deferred<Frame>();
    waits.set(id, reply.resolve);
    const timer = setTimeout(() => reply.resolve({ error: { message: `Codex ${method} 没有回应` } }), ms);
    try {
      wire.send({ id, method, params });
      const m = await Promise.race([reply.promise, wire.closed.then((e) => { throw e; })]);
      if (m.error) throw new Error(m.error.message ?? `Codex ${method} 失败`);
      return m.result ?? {};
    } finally { clearTimeout(timer); waits.delete(id); }
  };
  try {
    await ask("initialize", { clientInfo: { name: "komo", version: "0.0.1" } });
    wire.send({ method: "initialized" });
    return await talk(ask, (fn) => { listener = fn; }, wire.closed);
  } finally { wire.stop(); }
}

/** 问 CLI 登录了没有、是谁、什么套餐 */
export async function readAccount(target: CliTarget): Promise<Account> {
  if (driverOf(target.id) === "claude") {
    const { stdout } = await run(target, ["auth", "status", "--json"]);
    let status: Frame;
    try { status = JSON.parse(stdout); } catch { return { login: "unknown" }; }
    if (status?.loggedIn !== true) return { login: status?.loggedIn === false ? "signed-out" : "unknown" };
    return {
      login: "signed-in", email: text(status.email), plan: text(status.subscriptionType),
      method: /api.?key/i.test(String(status.authMethod)) || status.apiKeySource ? "api-key" : "subscription",
    };
  }
  const [status, account] = await Promise.all([
    run(target, ["login", "status"]),
    codexServer(target, (ask) => ask("account/read", { refreshToken: false })).then((r) => r.account as Frame | null, () => null),
  ]);
  const signedIn = status.code === 0 && /^(?:logged in|api key configured)\b/im.test(status.all);
  if (!signedIn) return { login: /^not logged in\b/im.test(status.all) ? "signed-out" : "unknown" };
  const apiKey = account?.type === "apiKey" || /^(?:api key configured|logged in using an api key)\b/im.test(status.all);
  return { login: "signed-in", method: apiKey ? "api-key" : "subscription", ...(account?.type === "chatgpt" && { email: text(account.email), plan: text(account.planType) }) };
}

interface Flow { view: SignInView; cancel: () => void; code?: (code: string) => void; done: boolean }

export class SignIns {
  private readonly flows = new Map<EngineId, Flow>();

  constructor(private readonly o: {
    /** 进度变了，让界面重画 */
    changed: () => void;
    /** 登录成了：重建引擎、重新读账号 */
    signedIn: (id: EngineId) => Promise<void>;
    open: (url: string) => void;
  }) {}

  view(id: EngineId): SignInView | null { return this.flows.get(id)?.view ?? null; }
  active(id: EngineId) { const f = this.flows.get(id); return !!f && !f.done; }

  start(target: CliTarget, o: { device?: boolean } = {}) {
    if (this.active(target.id)) return;
    const flow: Flow = { view: { phase: "starting" }, cancel: () => {}, done: false };
    this.flows.set(target.id, flow);
    const expiry = setTimeout(() => { flow.cancel(); fail(new Error("登录等了 15 分钟没有完成，请重新开始")); }, LIFETIME_MS);
    expiry.unref();
    const fail = (error: Error) => {
      if (flow.done) return;
      flow.done = true;
      flow.view = { phase: "failed", message: error.message };
      this.o.changed();
    };
    const work = driverOf(target.id) === "claude" ? this.claude(target, flow) : this.codex(target, flow, !!o.device);
    void work.then(async () => {
      if (flow.done) return;
      this.show(flow, { phase: "checking" });
      if ((await readAccount(target)).login !== "signed-in") throw new Error("CLI 说还没登录上，请重新开始");
      if (flow.done) return;
      flow.done = true;
      await this.o.signedIn(target.id);
      if (this.flows.get(target.id) === flow) this.flows.delete(target.id);
      this.o.changed();
    }).catch(fail).finally(() => clearTimeout(expiry));
    this.o.changed();
  }

  private show(flow: Flow, view: SignInView) {
    if (flow.done) return;
    flow.view = view;
    this.o.changed();
  }

  submitCode(id: EngineId, value: unknown) {
    const flow = this.flows.get(id);
    if (!flow || flow.done || !flow.code) throw new Error("这次登录已经结束了，请重新开始");
    flow.code(claudeCode(value));
    this.show(flow, { phase: "checking" });
  }

  cancel(id: EngineId) {
    const flow = this.flows.get(id);
    if (!flow) return;
    flow.done = true;
    flow.cancel();
    this.flows.delete(id);
    this.o.changed();
  }

  close() { for (const id of [...this.flows.keys()]) this.cancel(id); }

  private claude(target: CliTarget, flow: Flow) {
    return new Promise<void>((resolve, reject) => {
      const child: ChildProcess = spawn(target.path, ["auth", "login"], { cwd: homedir(), env: cliEnvironment(target.id, target.env), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let output = "", refused = false;
      const slow = setTimeout(() => { flow.cancel(); reject(new Error("Claude Code 没有给出登录链接，请确认它装好并且是新版本")); }, START_MS);
      flow.cancel = () => {
        child.kill("SIGTERM");
        setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 1500).unref();
      };
      child.stdin!.on("error", () => {});
      const read = (chunk: Buffer) => {
        const piece = stripVTControlCharacters(chunk.toString("utf8"));
        // 贴过授权码之后的输出只看成没成，不留下来：里面可能有回显的码
        if (flow.code) { refused ||= /invalid|expired|denied|rejected/i.test(piece); return; }
        output = (output + piece).slice(-32_768);
        // 链接可能分两次写出来，等这一行写完
        const url = output.split("\n").slice(0, -1).map((line) => signInLink("claude", /https:\/\/\S+/.exec(line)?.[0])).find(Boolean);
        if (!url) return;
        clearTimeout(slow);
        output = "";
        flow.code = (code) => { child.stdin!.write(`${code}\n`); };
        this.show(flow, { phase: "waiting", url, acceptsCode: true });
      };
      child.stdout!.on("data", read);
      child.stderr!.on("data", read);
      child.once("error", () => { clearTimeout(slow); reject(new Error("Claude Code 启动失败")); });
      child.once("close", (code) => {
        clearTimeout(slow);
        if (code === 0) resolve();
        else reject(new Error(refused ? "Claude 没有接受这个授权码，请重新登录，再完整复制一遍" : "Claude Code 中途退出了，请重试"));
      });
    });
  }

  private codex(target: CliTarget, flow: Flow, device: boolean) {
    return codexServer(target, async (ask, on, closed) => {
      const finished = deferred<Error | null>();
      flow.cancel = () => finished.resolve(new Error("已取消"));
      on((m) => {
        if (m.method === "account/login/completed") finished.resolve(m.params?.success ? null : new Error(m.params?.error || "ChatGPT 登录没有完成"));
      });
      const started = await ask("account/login/start", device ? { type: "chatgptDeviceCode" } : { type: "chatgpt" }, START_MS);
      const url = signInLink("codex", device ? started.verificationUrl : started.authUrl);
      if (!url) throw new Error("Codex 没有给出 OpenAI 的登录链接，请更新 Codex 再试");
      if (flow.done) return;
      this.o.open(url);
      this.show(flow, { phase: "waiting", url, ...(device && { userCode: text(started.userCode) }) });
      const error = await Promise.race([finished.promise, closed]);
      if (flow.done) await ask("account/login/cancel", { loginId: started.loginId }, 2000).catch(() => {});
      if (error) throw error;
    });
  }

  /** 退出后再问一次：CLI 说还登录着，就不能告诉人「已退出」 */
  async signOut(target: CliTarget) {
    if (this.active(target.id)) throw new Error("正在登录，先取消再退出");
    this.flows.delete(target.id);
    await run(target, driverOf(target.id) === "claude" ? ["auth", "logout"] : ["logout"], 20_000);
    const { login, method } = await readAccount(target);
    if (login === "signed-out") return;
    throw new Error(login === "signed-in"
      ? method === "api-key" ? "已退出账号，但环境变量里还有一个 API key 在用" : "CLI 说还登录着，没有退出成功"
      : "没能确认是否已退出，请重新检测");
  }
}
