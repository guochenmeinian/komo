import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, protocol, shell } from "electron";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const isMac = process.platform === "darwin";
const pageUrl = "komo://app/";
const frameHeight = 32;
const renderer = join(here, "renderer");
const fonts = join(root, "node_modules", "@fontsource-variable");
const assets = new Map([
  ["/", [join(renderer, "index.html"), "text/html; charset=utf-8"]],
  ["/app.js", [join(renderer, "app.js"), "text/javascript; charset=utf-8"]],
  ["/style.css", [join(renderer, "style.css"), "text/css; charset=utf-8"]],
  ["/fonts/geist.woff2", [join(fonts, "geist", "files", "geist-latin-wght-normal.woff2"), "font/woff2"]],
  ["/fonts/geist-mono.woff2", [join(fonts, "geist-mono", "files", "geist-mono-latin-wght-normal.woff2"), "font/woff2"]],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: "komo", privileges: { standard: true, secure: true } }]);
app.setName("Komo");
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "Komo"));

let win;
let runtime;
let subscribed = false;
let running = false;
let quitting = false;
let notifications = false;

async function serveAsset(request) {
  const url = new URL(request.url);
  const asset = url.host === "app" && assets.get(url.pathname);
  if (!asset || request.method !== "GET") return new Response(null, { status: 404 });
  const [path, type] = asset;
  return new Response(await readFile(path), {
    headers: { "content-type": type, "content-security-policy": csp, "x-content-type-options": "nosniff" },
  });
}

function fromDesktop(event) {
  return win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
    && event.senderFrame.url === pageUrl;
}

function publish(update) {
  if (subscribed && win && !win.isDestroyed()) win.webContents.send("komo:update", update);
}

function showError(error) {
  const detail = error instanceof Error ? error.message : String(error);
  dialog.showErrorBox("Komo 无法运行", detail);
  app.quit();
}

function wireRuntime() {
  const { fileLocation, ...actions } = runtime.actions;
  const handlers = {
    ...actions,
    async trashSession(id) {
      const session = runtime.snapshot().sessions.find((entry) => entry.id === id);
      if (!session) throw new Error("这段对话已不在会话列表中");
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        title: "删除对话",
        message: session.title || "删除这段对话？",
        detail: "对话会移到 Komo 的本地回收站。工作区文件、记忆、定时任务和 Langfuse 追踪会保留。",
        buttons: ["取消", "删除对话"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 1) actions.trashSession(id);
    },
    revealFile: (path) => shell.showItemInFolder(fileLocation(path)),
    setNotifications(enabled) {
      if (typeof enabled !== "boolean") throw new Error("无效的通知选项");
      notifications = enabled && Notification.isSupported();
      return notifications;
    },
  };
  for (const [name, action] of Object.entries(handlers)) {
    ipcMain.handle(`komo:${name}`, async (event, ...args) => {
      if (!fromDesktop(event)) throw new Error("操作只在 Komo 窗口可用");
      try {
        return { ok: true, value: await action(...args) };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    });
  }

  ipcMain.on("komo:subscribe", (event) => {
    if (!fromDesktop(event)) return;
    subscribed = true;
    publish({ snapshot: runtime.snapshot() });
    if (!running) {
      running = true;
      void runtime.run().catch(showError);
    }
  });

  runtime.on((event) => {
    if (event.type === "turn_start" && event.due && notifications && !win?.isFocused()) {
      new Notification({ title: "Komo 定时任务", body: event.due.task.prompt }).show();
    }
    publish(event.type === "state" ? { snapshot: runtime.snapshot() } : { event });
  });
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    title: "Komo",
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    trafficLightPosition: isMac ? { x: 14, y: 10 } : undefined,
    titleBarOverlay: isMac ? undefined : { height: frameHeight, color: "#00000000", symbolColor: dark ? "#f5f5f5" : "#11151a" },
    backgroundColor: dark ? "#14171c" : "#edf0f3",
    autoHideMenuBar: !isMac,
    show: false,
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const window = win;
  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => {
    if (isMac && !quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on("closed", () => { win = undefined; subscribed = false; });

  const page = window.webContents;
  page.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) subscribed = false;
  });
  page.on("will-navigate", (event) => event.preventDefault());
  page.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(console.error);
    return { action: "deny" };
  });
  return window.loadURL(pageUrl);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
}

app.on("activate", showWindow);
app.on("second-instance", showWindow);
app.on("window-all-closed", () => { if (!isMac) app.quit(); });
app.on("before-quit", (event) => {
  if (quitting || !runtime) return;
  event.preventDefault();
  quitting = true;
  const timeout = setTimeout(() => app.exit(0), 3000);
  void runtime.close().catch(console.error).finally(() => {
    clearTimeout(timeout);
    app.exit(0);
  });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.quit());

async function start() {
  await app.whenReady();
  protocol.handle("komo", serveAsset);
  if (isMac) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" },
      { label: "显示", submenu: [{ role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
      { role: "windowMenu" },
    ]));
  } else {
    const syncButtons = () => win?.setTitleBarOverlay({
      height: frameHeight, color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#f5f5f5" : "#11151a",
    });
    nativeTheme.on("updated", syncButtons);
  }
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  register();
  const { createDesktopRuntime } = await import("../src/desktop.ts");
  runtime = await createDesktopRuntime();
  wireRuntime();
  await createWindow();
}

if (app.requestSingleInstanceLock()) void start().catch(showError);
else app.quit();
