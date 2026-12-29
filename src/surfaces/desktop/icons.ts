/** Obsidian 的 Iconize 插件给笔记和文件夹设的图标。只读它的配置；图标形状来自随附的 Lucide（lucide.json） */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** svg 是 24×24 画布里的内容，只会来自随附的图标集；其他字符（例如 ↩）走 text */
export interface NoteIcon { svg?: string; text?: string; color?: string }

let shapes: Record<string, string> | undefined;
function lucide(name: string): string | undefined {
  shapes ??= (JSON.parse(readFileSync(new URL("./lucide.json", import.meta.url), "utf8")) as { icons: Record<string, string> }).icons;
  const key = name.slice(2).toLowerCase();
  return /^Li[A-Z][A-Za-z0-9]*$/.test(name) && Object.hasOwn(shapes, key) ? shapes[key] : undefined;
}

const colorOf = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value) ? value : undefined;

/** 键是库内的相对路径（NFC）。没装插件、配置坏了都当作没有图标 */
export async function vaultIcons(root: string): Promise<Record<string, NoteIcon>> {
  const icons: Record<string, NoteIcon> = {};
  try {
    const { settings, ...paths } = JSON.parse(await readFile(join(root, ".obsidian/plugins/obsidian-icon-folder/data.json"), "utf8")) as Record<string, unknown>;
    const common = colorOf((settings as { iconColor?: unknown } | undefined)?.iconColor);
    for (const [path, value] of Object.entries(paths)) {
      const { iconName, iconColor } = (typeof value === "string" ? { iconName: value } : value ?? {}) as { iconName?: unknown; iconColor?: unknown };
      if (typeof iconName !== "string") continue;
      const svg = lucide(iconName), color = colorOf(iconColor) ?? common;
      if (svg) icons[path.normalize("NFC")] = { svg, color };
      else if (/[^\x00-\x7f]/.test(iconName) && iconName.length <= 12) icons[path.normalize("NFC")] = { text: iconName, color };
    }
  } catch { /* 没有图标也能用 */ }
  return icons;
}

/** 正文里的 :LiMusic: */
export function namedIcons(names: unknown): Record<string, string> {
  if (!Array.isArray(names)) throw new Error("无效的图标");
  return Object.fromEntries(names.slice(0, 200).flatMap((name) => {
    const svg = typeof name === "string" && lucide(name);
    return svg ? [[name, svg]] : [];
  }));
}
