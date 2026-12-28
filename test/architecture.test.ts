/**
 * 目录之间的依赖方向。下面的列表从底到顶，一个目录只能导入自己和排在它前面的目录：
 * 例如 harness/ 可以用 tools/，但不能导入 runtime/。想反着用时，把共用的部分往下放，或者由上层传进来。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LAYERS = ["shared", "tools", "mcp", "harness", "memory", "music", "engines", "runtime", "surfaces"];
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g;

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => /\.m?ts$/.test(f) && !/ \d+\.m?ts$/.test(f));
const layerOf = (path: string) => relative(SRC, path).split(sep)[0];

test("src 下的每个文件都在一个已知的目录里", () => {
  assert.ok(files.length > 40);
  assert.deepEqual(files.filter((f) => !LAYERS.includes(f.split(sep)[0])), []);
});

test("依赖只能从上层指向下层", () => {
  const wrong: string[] = [];
  for (const file of files) {
    const from = file.split(sep)[0];
    for (const [, path] of readFileSync(join(SRC, file), "utf8").matchAll(IMPORT)) {
      const to = layerOf(resolve(SRC, dirname(file), path));
      if (LAYERS.indexOf(to) > LAYERS.indexOf(from)) wrong.push(`${file} → ${path}`);
    }
  }
  assert.deepEqual(wrong, []);
});
