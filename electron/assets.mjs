// Only these files may be served over komo://app. Keep runtime code and user
// files out of the renderer even when new modules are added to the repository.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const renderer = join(here, "renderer");
const web = join(here, "../web");
const modules = join(here, "../node_modules");
const js = "text/javascript; charset=utf-8";
const css = "text/css; charset=utf-8";
const scripts = [
  "app", "ai-page", "app-marks", "brief", "capture", "drawer", "engrave",
  "live", "mcp-paste", "mentions", "notes", "practice", "rate", "reader", "scrubber", "settings", "skills",
  "songs", "study-context", "tab", "workspace",
];

export const assets = new Map([
  ["/", [join(renderer, "index.html"), "text/html; charset=utf-8"]],
  ["/komo.svg", [join(here, "komo.svg"), "image/svg+xml"]],
  ["/pdf.mjs", [join(modules, "pdfjs-dist/build/pdf.min.mjs"), js]],
  ["/pdf.worker.mjs", [join(modules, "pdfjs-dist/build/pdf.worker.min.mjs"), js]],
  ["/alphaTab.mjs", [join(modules, "@coderline/alphatab/dist/alphaTab.core.min.mjs"), js]],
  ["/Bravura.woff2", [join(modules, "@coderline/alphatab/dist/font/Bravura.woff2"), "font/woff2"]],
]);
for (const name of scripts) assets.set(`/${name}.js`, [join(renderer, name + ".js"), js]);
for (const name of ["style", "songs", "workspace"]) assets.set(`/${name}.css`, [join(renderer, name + ".css"), css]);
for (const name of ["activity", "render", "session-tools"]) assets.set(`/${name}.js`, [join(web, name + ".js"), js]);
for (const name of ["render", "session-tools"]) assets.set(`/${name}.css`, [join(web, name + ".css"), css]);
for (const name of ["geist", "geist-mono"]) {
  assets.set(`/fonts/${name}.woff2`, [
    join(modules, "@fontsource-variable", name, "files", name + "-latin-wght-normal.woff2"), "font/woff2",
  ]);
}
