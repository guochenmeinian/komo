import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** 在 PATH 里找一个命令，或者确认给的路径能执行；找不到返回 undefined */
export const executable = (command: string) => {
  const candidates = /[/\\]/.test(command)
    ? [command]
    : (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  return candidates.find((path) => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
  });
};
