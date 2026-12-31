/**
 * 引擎实例编号。照 OpenMausBot：一个驱动（pi / codex / claude）可以有好几个实例，每个实例一份账号或接口。
 *   claude            这台电脑上的 Claude Code，用你自己的登录
 *   claude-1a2b3c4d   另加的 Claude 账号，或另加的 Claude 接口
 *   pi-9f8e7d6c       另加的一家 API 服务
 * 驱动写在编号里，所以会话文件、队列里只存编号就够了。
 */
export const ENGINE_LABELS = { pi: "Komo (pi-based)", codex: "Codex", claude: "Claude Code" } as const;
export type DriverKind = keyof typeof ENGINE_LABELS;
export type EngineId = string;

export const DRIVERS = Object.keys(ENGINE_LABELS) as DriverKind[];
const PATTERN = /^(pi|codex|claude)(?:-[a-f0-9]{8})?$/;

/** 编号属于哪个驱动；不认识的编号返回 null */
export const driverOf = (id: string | undefined | null): DriverKind | null => (PATTERN.exec(id ?? "")?.[1] as DriverKind | undefined) ?? null;

export function engineId(value: unknown): EngineId {
  if (typeof value === "string" && PATTERN.test(value)) return value;
  throw new Error("执行引擎应为 pi、codex、claude，或者它们的一个账号");
}
