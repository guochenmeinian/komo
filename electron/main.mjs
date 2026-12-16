import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, session, shell } from "electron";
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
const appIcon = join(here, "komo.png");
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|od[tsp])$/i;
const assets = new Map([
  ["/", [join(renderer, "index.html"), "text/html; charset=utf-8"]],
  ["/app.js", [join(renderer, "app.js"), "text/javascript; charset=utf-8"]],
  ["/activity.js", [join(root, "web", "activity.js"), "text/javascript; charset=utf-8"]],
  ["/render.js", [join(root, "web", "render.js"), "text/javascript; charset=utf-8"]],
  ["/session-tools.js", [join(root, "web", "session-tools.js"), "text/javascript; charset=utf-8"]],
  ["/brief.js", [join(here, "renderer", "brief.js"), "text/javascript; charset=utf-8"]],
  ["/skills.js", [join(here, "renderer", "skills.js"), "text/javascript; charset=utf-8"]],
  ["/settings.js", [join(renderer, "settings.js"), "text/javascript; charset=utf-8"]],
  ["/ai-page.js", [join(renderer, "ai-page.js"), "text/javascript; charset=utf-8"]],
  ["/app-marks.js", [join(renderer, "app-marks.js"), "text/javascript; charset=utf-8"]],
  ["/mcp-paste.js", [join(renderer, "mcp-paste.js"), "text/javascript; charset=utf-8"]],
  ["/profile.svg", [join(renderer, "profile.svg"), "image/svg+xml"]],
  ["/style.css", [join(renderer, "style.css"), "text/css; charset=utf-8"]],
  ["/render.css", [join(root, "web", "render.css"), "text/css; charset=utf-8"]],
  ["/session-tools.css", [join(root, "web", "session-tools.css"), "text/css; charset=utf-8"]],
  ["/fonts/geist.woff2", [join(fonts, "geist", "files", "geist-latin-wght-normal.woff2"), "font/woff2"]],
  ["/fonts/geist-mono.woff2", [join(fonts, "geist-mono", "files", "geist-mono-latin-wght-normal.woff2"), "font/woff2"]],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: "komo", privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true } }]);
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
    async scanCodingAgents() {
      const result = await runtime.scanCodingAgents();
      publish({ snapshot: runtime.snapshot() });
      return result;
    },
    async chooseCodingAgent(id, automatic = false) {
      if (!["codex", "claude"].includes(id) || typeof automatic !== "boolean") {
        throw new Error("无效的 Coding Agent");
      }
      if (automatic) await runtime.chooseCodingAgent(id, null);
      else {
        const choice = await dialog.showOpenDialog(win, { title: "选择 Coding Agent 的可执行文件", properties: ["openFile"] });
        if (choice.canceled || !choice.filePaths[0]) return false;
        await runtime.chooseCodingAgent(id, choice.filePaths[0]);
      }
      publish({ snapshot: runtime.snapshot() });
      return true;
    },
    revealFile: (path) => shell.showItemInFolder(fileLocation(path)),
    // 只开文档：脚本、应用这类双击会执行的不给开
    openFile: async (path) => {
      const full = fileLocation(path);
      if (!DOCUMENT.test(full)) throw new Error("这种文件请在文件管理器里打开");
      const error = await shell.openPath(full);
      if (error) throw new Error(error);
    },
    fileThumbnail: async (path) => {
      const full = fileLocation(path);
      if (process.platform === "linux") return null;
      return nativeImage.createThumbnailFromPath(full, { width: 240, height: 240 }).then((image) => image.isEmpty() ? null : image.toDataURL(), () => null);
    },
    async chooseWorkspace(sessionId, asDefault = false) {
      if (typeof asDefault !== "boolean") throw new Error("无效的选项");
      const choice = await dialog.showOpenDialog(win, {
        title: asDefault ? "新会话默认的工作目录" : "这个会话的工作目录", properties: ["openDirectory", "createDirectory"],
      });
      if (choice.canceled || !choice.filePaths[0]) return null;
      return asDefault ? runtime.actions.setDefaultWorkspace(choice.filePaths[0]) : runtime.actions.setWorkspace(choice.filePaths[0], sessionId);
    },
    async chooseFiles(sessionId) {
      const choice = await dialog.showOpenDialog(win, { title: "附加文件", properties: ["openFile", "multiSelections"] });
      if (choice.canceled || !choice.filePaths.length) return [];
      return runtime.actions.attach(choice.filePaths, sessionId);
    },
    attach: (paths, sessionId) => runtime.actions.attach(paths, sessionId),
    async chooseVault() {
      const choice = await dialog.showOpenDialog(win, { title: "选择 Obsidian vault 文件夹", properties: ["openDirectory"] });
      if (choice.canceled || !choice.filePaths[0]) return null;
      await runtime.actions.mcpPreset("obsidian", { vault: choice.filePaths[0] });
      return choice.filePaths[0];
    },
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
    if (event.type === "brief" && notifications && !win?.isFocused()) {
      new Notification({ title: "今天的简报", body: event.count > 1 ? `${event.title}，还有 ${event.count - 1} 条` : event.title }).show();
    }
    publish(event.type === "state" ? { snapshot: runtime.snapshot() } : { event });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    title: "Komo",
    icon: appIcon,
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    trafficLightPosition: isMac ? { x: 16, y: 18 } : undefined,
    titleBarOverlay: isMac ? undefined : { height: frameHeight, color: "#00000000", symbolColor: "#f5f5f5" },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#121211" : "#f5f4f1",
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
    app.dock.setIcon(appIcon);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" },
      { label: "显示", submenu: [{ role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
      { role: "windowMenu" },
    ]));
  } else {
    const syncButtons = () => win?.setTitleBarOverlay({
      height: frameHeight, color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#ecebe6" : "#151514",
    });
    nativeTheme.on("updated", syncButtons);
  }
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  register();
  const { createDesktopRuntime } = await import("../src/surfaces/desktop/runtime.ts");
  runtime = await createDesktopRuntime(app.getPath("userData"), (url) => session.defaultSession.resolveProxy(url));
  wireRuntime();
  await createWindow();
}

if (app.requestSingleInstanceLock()) void start().catch(showError);
else app.quit();
