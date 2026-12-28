/**
 * 命令行的样子：颜色、工具调用行、每轮的状态行、等待时的转圈。只用 ANSI 转义，不引依赖。
 * 不是终端（管道、重定向）或设了 NO_COLOR 时不上色、不转圈；FORCE_COLOR=1 强制上色。
 *
 *   › sandbox 里有啥
 *
 *   ⏺ fs__list_directory  path=sandbox
 *     ⎿ [FILE] hello.txt
 *       [FILE] plan.md
 *
 *   sandbox 里有这两个文件：…
 *
 *   ── 2 步 · 3.4s · 输入 605 · 缓存 2.8k (82%) · 输出 50 · 上下文 2.0k/102k · 追踪 ee46b7b2 ──
 */

const env = process.env;
export const colorOn = env.FORCE_COLOR ? env.FORCE_COLOR !== "0" : !!process.stdout.isTTY && !env.NO_COLOR;

const sgr = (open: number, close: number) => (s: string) => (colorOn ? `\x1b[${open}m${s}\x1b[${close}m` : s);
export const c = {
  bold: sgr(1, 22), dim: sgr(2, 22), italic: sgr(3, 23),
  red: sgr(31, 39), green: sgr(32, 39), yellow: sgr(33, 39), blue: sgr(34, 39), magenta: sgr(35, 39), cyan: sgr(36, 39), gray: sgr(90, 39),
};

/** 终端里可点的链接（OSC 8）；不上色时只给文字 */
export const link = (text: string, url?: string) => (colorOn && url ? `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\` : text);

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;[^\x1b]*\x1b\\/g, "");

/** 1573 → 1.6k，999 → 999 */
export const fmtTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));

const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** 根目录下的绝对路径显示成相对的，例如 /…/komo/sandbox/plan.md → sandbox/plan.md */
export function shortPath(v: string, root?: string): string {
  if (!root || !v.startsWith(root)) return v;
  const base = root.split("/").pop()!;
  return `${base}${v.slice(root.length)}`;
}

/** 工具调用一行：名字加精简过的参数 */
export function toolCallLine(name: string, args: unknown, root?: string): string {
  const parts = args && typeof args === "object"
    ? Object.entries(args as Record<string, unknown>).map(([k, v]) => `${k}=${typeof v === "string" ? shortPath(v, root) : JSON.stringify(v)}`)
    : [JSON.stringify(args)];
  return `${c.bold(name)}  ${c.gray(oneLine(parts.join(" "), 90))}`;
}

/** 工具结果：最多 maxLines 行，每行截到 100 字，剩下的写成 … 还有 N 行 */
export function toolResultLines(output: string, ok: boolean, root?: string, maxLines = 3): string[] {
  const lines = output.split("\n").filter((l) => l.trim()).map((l) => oneLine(root ? l.split(root).join(root.split("/").pop()) : l, 100));
  if (!lines.length) lines.push("(空)");
  const shown = lines.slice(0, maxLines).map((l) => (ok ? c.gray(l) : c.red(l)));
  if (lines.length > maxLines) shown.push(c.gray(`… 还有 ${lines.length - maxLines} 行`));
  return shown;
}

export interface TurnStats {
  steps: number;
  ms: number;
  input: number;
  cacheRead: number;
  output: number;
  context: number;
  contextLimit: number;
  traceId: string;
  traceUrl?: string;
}

/** 每轮结束的状态行：暗色，两头一道横线 */
export function statusLine(s: TurnStats): string {
  const prompt = s.input + s.cacheRead;
  const hit = prompt ? Math.round((s.cacheRead / prompt) * 100) : 0;
  const ctxPct = s.contextLimit ? s.context / s.contextLimit : 0;
  const ctx = `上下文 ${fmtTokens(s.context)}/${fmtTokens(s.contextLimit)}`;
  const parts = [
    `${s.steps} 步`, `${(s.ms / 1000).toFixed(1)}s`,
    `输入 ${fmtTokens(s.input)}`, `缓存 ${fmtTokens(s.cacheRead)} (${hit}%)`, `输出 ${fmtTokens(s.output)}`,
    ctxPct >= 0.8 ? c.yellow(ctx) : ctx,
    `追踪 ${link(c.blue(s.traceId.slice(0, 8)), s.traceUrl)}`,
  ];
  // 里面嵌的颜色结束时会回到默认色，换成回到灰色，整行才是暗的
  return c.gray(`── ${parts.join(" · ")} ──`.replaceAll("\x1b[39m", "\x1b[90m"));
}

/** 终端里的显示宽度：中日韩字符占两格 */
export const width = (s: string) => [...stripAnsi(s)].reduce((n, ch) => n + (ch.codePointAt(0)! >= 0x2e80 ? 2 : 1), 0);

/**
 * 启动时的信息块：一行一项，标签对齐
 *   ◆ komo
 *     模型  turing/gpt-5.4-mini
 *     会话  ab612016 · 4 条消息 · 上下文 2.0k / 102k
 */
export function header(title: string, rows: [string, string][]): string[] {
  const w = Math.max(...rows.map(([k]) => width(k)));
  return [`  ${c.cyan("◆")} ${c.bold(title)}`, ...rows.map(([k, v]) => `    ${c.gray(k + " ".repeat(w - width(k)))}  ${v}`)];
}

/** 流式文本：每行前面缩进两格 */
export class Indenter {
  private atLineStart = true;
  constructor(private out: (s: string) => void, private pad = "  ") {}
  write(text: string) {
    let s = "";
    for (const ch of text) {
      if (this.atLineStart && ch !== "\n") { s += this.pad; this.atLineStart = false; }
      s += ch;
      if (ch === "\n") this.atLineStart = true;
    }
    this.out(s);
  }
  get fresh() { return this.atLineStart; }
  reset() { this.atLineStart = true; }
}

/** 等模型时转圈；不是终端就什么都不做 */
export class Spinner {
  private timer: NodeJS.Timeout | null = null;
  private i = 0;
  private static frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  start(label = "思考中") {
    if (!colorOn || !process.stdout.isTTY || this.timer) return;
    const t0 = Date.now();
    this.timer = setInterval(() => {
      const f = Spinner.frames[this.i++ % Spinner.frames.length];
      process.stdout.write(`\r  ${c.cyan(f)} ${c.gray(`${label} ${((Date.now() - t0) / 1000).toFixed(0)}s`)}\x1b[K`);
    }, 80);
  }
  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    process.stdout.write("\r\x1b[K");
  }
}

/** Langfuse 里一条 trace 的地址；LANGFUSE_PROJECT_ID 默认 komo */
export const traceUrl = (traceId: string, e: NodeJS.ProcessEnv = env) => {
  const ui = e.LANGFUSE_UI || e.LANGFUSE_HOST;
  return ui ? `${ui.replace(/\/$/, "")}/project/${e.LANGFUSE_PROJECT_ID || "komo"}/traces/${traceId}` : undefined;
};
