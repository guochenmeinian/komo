import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, protocol, shell } from "electron";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const isMac = process.platform === "darwin";
const pageUrl = "komo://app/";
const renderer = join(here, "renderer");
const fonts = join(root, "node_modules", "@fontsource-variable");
const appIcon = join(here, "komo.png");
const assets = new Map([
  ["/", [join(renderer, "index.html"), "text/html; charset=utf-8"]],
  ["/app.js", [join(renderer, "app.js"), "text/javascript; charset=utf-8"]],
  ["/icons.js", [join(renderer, "icons.js"), "text/javascript; charset=utf-8"]],
  ["/tab.js", [join(renderer, "tab.js"), "text/javascript; charset=utf-8"]],
  ["/style.css", [join(renderer, "style.css"), "text/css; charset=utf-8"]],
  ["/profile.svg", [join(renderer, "profile.svg"), "image/svg+xml"]],
  ["/komo.svg", [join(here, "komo.svg"), "image/svg+xml"]],
  ["/fonts/geist.woff2", [join(fonts, "geist", "files", "geist-latin-wght-normal.woff2"), "font/woff2"]],
  ["/fonts/geist-mono.woff2", [join(fonts, "geist-mono", "files", "geist-mono-latin-wght-normal.woff2"), "font/woff2"]],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: "komo", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.setName("Komo Music");
// 和旧的 Komo 助手分开放，互不影响
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "Komo Music"));

let win, studio, codex;
let quitting = false;

/** 拖动进度条要靠 Range */
async function serveVideo(id, request) {
  if (studio.get(id)?.video.state !== "done") return new Response(null, { status: 404 });
  const path = studio.path(id, "video.mp4"), { size } = await stat(path);
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  let start = 0, end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); } else start = Math.max(0, size - Number(range[2]));
    if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  }
  const stream = createReadStream(path, { start, end });
  stream.on("error", () => {});
  return new Response(Readable.toWeb(stream), {
    status: range ? 206 : 200,
    headers: { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": String(end - start + 1), ...(range && { "content-range": `bytes ${start}-${end}/${size}` }) },
  });
}

async function serve(request) {
  const url = new URL(request.url);
  if (url.host !== "app" || request.method !== "GET") return new Response(null, { status: 404 });
  const video = /^\/video\/([\w-]+)$/.exec(url.pathname);
  if (video) return serveVideo(video[1], request);
  const asset = assets.get(url.pathname);
  if (!asset) return new Response(null, { status: 404 });
  return new Response(await readFile(asset[0]), { headers: { "content-type": asset[1], "content-security-policy": csp, "x-content-type-options": "nosniff" } });
}

const publish = (event) => { if (win && !win.isDestroyed()) win.webContents.send("komo:event", event); };

function wire(extensions) {
  const actions = {
    list: () => studio.list(),
    view: (id) => studio.view(id),
    addUrl: (url) => studio.add({ url: String(url) }),
    addFile: (path) => studio.add({ path: String(path) }),
    async chooseFile() {
      const choice = await dialog.showOpenDialog(win, { title: "选择视频", properties: ["openFile"], filters: [{ name: "视频", extensions }] });
      return choice.canceled || !choice.filePaths[0] ? null : studio.add({ path: choice.filePaths[0] });
    },
    retry: (id) => studio.retry(id),
    async remove(id) {
      const song = studio.get(id);
      const { response } = await dialog.showMessageBox(win, { type: "question", message: `删除「${song?.title}」？`, detail: "视频、谱和聊天会一起移到废纸篓。", buttons: ["移到废纸篓", "取消"], defaultId: 0, cancelId: 1 });
      if (response !== 0) return false;
      await shell.trashItem(studio.remove(id));
      return true;
    },
    editNote: (id, note, change) => studio.editNote(id, note, change),
    undo: (id) => studio.undoEdit(id),
    say: (id, text, bars) => studio.say(id, String(text), bars ?? undefined),
    stop: (id) => studio.stopTalking(id),
    copyText: (id) => clipboard.writeText(studio.text(id)),
  };
  ipcMain.handle("komo:call", async (event, name, args) => {
    try {
      if (event.senderFrame?.url !== pageUrl || !Object.hasOwn(actions, name)) throw new Error("不支持的操作");
      return { ok: true, value: await actions[name](...args) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  studio.on("change", (id) => publish({ type: "change", id }));
  studio.on("draft", (id, text) => publish({ type: "draft", id, text }));
  studio.on("loop", (id, bars) => publish({ type: "loop", id, bars }));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 600, title: "Komo", icon: appIcon,
    titleBarStyle: isMac ? "hiddenInset" : "default", trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121211" : "#f5f4f1", autoHideMenuBar: !isMac, show: false,
    webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const window = win;
  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => { if (isMac && !quitting) { event.preventDefault(); window.hide(); } });
  window.on("closed", () => { win = undefined; });
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  return window.loadURL(pageUrl);
}
const showWindow = () => { if (win?.isMinimized()) win.restore(); win?.show(); };

app.on("activate", showWindow);
app.on("second-instance", showWindow);
app.on("window-all-closed", () => { if (!isMac) app.quit(); });
app.on("before-quit", () => { quitting = true; studio?.close(); codex?.close(); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.quit());

async function start() {
  await app.whenReady();
  protocol.handle("komo", serve);
  if (isMac) {
    app.dock.setIcon(appIcon);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" },
      { label: "显示", submenu: [{ role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
      { role: "windowMenu" },
    ]));
  }
  register();
  const [{ Studio, analyzeVideo }, { Codex }, media, { loadShellPath }] = await Promise.all(
    ["studio", "codex", "media", "shell-path"].map((m) => import(`../src/${m}.ts`)));
  await loadShellPath();
  const data = app.getPath("userData");
  codex = new Codex(data);
  studio = new Studio(join(data, "songs"), { ask: codex.ask, media, analyze: analyzeVideo });
  wire(media.VIDEO_EXTENSIONS);
  await createWindow();
}

if (app.requestSingleInstanceLock()) void start().catch((error) => { dialog.showErrorBox("Komo 无法运行", String(error?.message ?? error)); app.exit(1); });
else app.quit();
