/**
 * 网页的文件页：列出、预览文件目录（KOMO_FS_ROOT，默认 sandbox/）里的文件。参考 OpenManus 网页的文件预览和下载，
 * 但它的下载接口不限制目录，这里只认文件目录里的相对路径：
 *
 *   路径      先拼到根目录下再 realpath，必须还在根目录里（挡 ../ 和指向外面的软链接）
 *   跳过      以 . 开头的文件和目录（例如 bash 的 .tmp/）
 *   大小      预览最多 2MB；列表最多 500 个
 */
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";

export interface FileInfo { path: string; size: number; mtime: number }

export const MAX_PREVIEW = 2 * 1024 * 1024;
const MAX_LIST = 500;

export const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

/** 按修改时间从新到旧 */
export function listFiles(root: string): FileInfo[] {
  const out: FileInfo[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || out.length >= MAX_LIST) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) { const s = statSync(full); out.push({ path: relative(root, full), size: s.size, mtime: s.mtimeMs }); }
    }
  };
  walk(root);
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** 相对路径 → 根目录里的真实路径；出了根目录、是隐藏文件或不是普通文件就报错 */
export function resolveInRoot(root: string, rel: string): string {
  if (!rel || rel.includes("\0")) throw new Error("bad path");
  const realRoot = realpathSync(root);
  const full = realpathSync(resolve(realRoot, rel)); // 不存在会抛 ENOENT
  if (full !== realRoot && !full.startsWith(realRoot + sep)) throw new Error("path is outside the file root");
  if (relative(realRoot, full).split(sep).some((p) => p.startsWith("."))) throw new Error("hidden files are not shown");
  if (!statSync(full).isFile()) throw new Error("not a file");
  return full;
}

/** 读一个文件给浏览器：图片按图片类型，其余一律当纯文本（html、svg 也不让浏览器执行） */
export function readForPreview(root: string, rel: string): { body: Buffer; type: string } {
  const full = resolveInRoot(root, rel);
  if (statSync(full).size > MAX_PREVIEW) throw new Error("file is larger than 2MB");
  const image = IMAGE_TYPES[extname(full).toLowerCase()];
  const body = readFileSync(full);
  if (!image && body.subarray(0, 8000).includes(0)) throw new Error("这种文件不能在这里预览");
  return { body, type: image ?? "text/plain; charset=utf-8" };
}
