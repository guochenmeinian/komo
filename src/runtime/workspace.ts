/**
 * 工作目录的校验，照 OpenMausBot 的 validateBotCwd 和 sharedProjectFolder：
 * 存在的绝对路径（~ 展开），必须是文件夹；不能落在 komo 自己的数据目录里（按真实路径判断，软链接绕不过去）。
 */
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";

export function validateWorkspace(input: unknown, dataDir: string): string {
  if (typeof input !== "string" || !input.trim()) throw new Error("工作目录要是一个路径");
  const trimmed = input.trim();
  const expanded = trimmed === "~" || trimmed.startsWith("~/") ? homedir() + trimmed.slice(1) : trimmed;
  if (!isAbsolute(expanded)) throw new Error("工作目录要写绝对路径");
  const path = resolve(expanded);
  let stat;
  try { stat = statSync(path); } catch { throw new Error(`这个文件夹不存在：${path}`); }
  if (!stat.isDirectory()) throw new Error(`这不是文件夹：${path}`);
  let real: string, data: string;
  try { real = realpathSync(path); data = realpathSync(resolve(dataDir)); } catch { return path; }
  for (const candidate of [path, real]) {
    const rel = relative(data, candidate);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) throw new Error("不能把 komo 自己的数据目录当工作目录");
  }
  return path;
}
