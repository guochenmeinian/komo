// Only these files may be served over komo://app. Keep runtime code and user
// files out of the renderer even when new modules are added to the repository.
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const renderer = join(here, "renderer");
const web = join(here, "../web");
const modules = join(here, "../node_modules");
const js = "text/javascript; charset=utf-8";
const css = "text/css; charset=utf-8";
const scripts = [
  "app", "ai-page", "app-marks", "brief", "capture", "drawer", "editor", "engrave", "folder",
  "backing", "band", "chart-view", "chords", "fretboard", "live", "now-playing", "pluck", "mcp-paste", "mentions", "notes", "panes", "progress", "rail", "rate", "reader", "scrubber", "settings", "skills", "solo-brief", "solo-check", "rhythm", "takes", "tones", "chart-make",
  "chat-tabs", "chord-sheet", "music-tools", "tuner", "side-row", "songs", "study-context", "synth", "tab", "workspace",
];

export const assets = new Map([
  ["/", [join(renderer, "index.html"), "text/html; charset=utf-8"]],
  ["/komo.svg", [join(here, "komo.svg"), "image/svg+xml"]],
  ["/pdf.mjs", [join(modules, "pdfjs-dist/build/pdf.min.mjs"), js]],
  ["/pdf.worker.mjs", [join(modules, "pdfjs-dist/build/pdf.worker.min.mjs"), js]],
  ["/alphaTab.mjs", [join(modules, "@coderline/alphatab/dist/alphaTab.core.min.mjs"), js]],
  ["/band.sf2", [join(modules, "@coderline/alphatab/dist/soundfont/sonivox.sf2"), "application/octet-stream"]],
  ["/guitar.sf2", [join(here, "sounds/guitar.sf2"), "application/octet-stream"]],
  ["/emily.bin", [join(here, "sounds/emily.bin"), "application/octet-stream"]],
  ["/Bravura.woff2", [join(modules, "@coderline/alphatab/dist/font/Bravura.woff2"), "font/woff2"]],
]);
// 扫描件的图片解码（传真压缩、JBIG2、JPEG 2000）、中日韩字符映射和标准字体。缺了它们 pdf.js 只留白页，不报错
for (const name of ["jbig2_nowasm_fallback.js", "openjpeg_nowasm_fallback.js"]) {
  assets.set(`/pdf/decode/${name}`, [join(modules, "pdfjs-dist/wasm", name), js]);
}
for (const [url, dir] of [["cmaps", "cmaps"], ["fonts", "standard_fonts"]]) {
  for (const name of readdirSync(join(modules, "pdfjs-dist", dir))) {
    if (/\.(bcmap|pfb|ttf)$/.test(name)) assets.set(`/pdf/${url}/${name}`, [join(modules, "pdfjs-dist", dir, name), "application/octet-stream"]);
  }
}
for (const name of scripts) assets.set(`/${name}.js`, [join(renderer, name + ".js"), js]);
for (const name of ["style", "songs", "workspace", "music-tools"]) assets.set(`/${name}.css`, [join(renderer, name + ".css"), css]);
for (const name of ["activity", "render", "session-tools"]) assets.set(`/${name}.js`, [join(web, name + ".js"), js]);
for (const name of ["render", "session-tools"]) assets.set(`/${name}.css`, [join(web, name + ".css"), css]);
for (const name of ["geist", "geist-mono"]) {
  assets.set(`/fonts/${name}.woff2`, [
    join(modules, "@fontsource-variable", name, "files", name + "-latin-wght-normal.woff2"), "font/woff2",
  ]);
}
