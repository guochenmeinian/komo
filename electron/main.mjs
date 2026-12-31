import { readLibrary } from "./ireal-library.mjs";
import { chartLink, sheetLink, searchLink } from "./ireal.mjs";
import { assets } from "./assets.mjs";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, protocol, session, shell } from "electron";
import { constants, createReadStream, existsSync } from "node:fs";
import { cp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const isMac = process.platform === "darwin";
const pageUrl = "komo://app/";
const frameHeight = 32;
const appIcon = join(here, "komo.png");
const DOCUMENT = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|od[tsp])$/i;
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: "komo", privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true, stream: true } }]);
app.setName("Komo");
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "Komo"));

let win;
let runtime;
let subscribed = false;
let reading = false;
let running = false;
let quitting = false;
let notifications = false;

/** 拖动进度条要靠 Range */
async function serveVideo(id, request) {
  const path = runtime.songPath(id);
  if (!path) return new Response(null, { status: 404 });
  const { size } = await stat(path), range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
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

async function serveAsset(request) {
  const url = new URL(request.url);
  const video = url.host === "app" && request.method === "GET" && /^\/video\/([\w-]+)$/.exec(url.pathname);
  if (video && runtime) return serveVideo(video[1], request);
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
  // 桌面已按事件追加消息，只在订阅或切换会话时传历史。
  let shownId;
  function publishState() {
    if (!subscribed) return;
    const snapshot = runtime.snapshot(shownId);
    shownId = snapshot.session.id;
    publish({ snapshot });
  }
  const { fileLocation, openFolder, importBooks, ...actions } = runtime.actions;
  const handlers = {
    ...actions,
    async saveNote(title, text) {
      if (typeof title !== "string" || typeof text !== "string" || !text.trim()) throw Error("没有可导出的笔记");
      const defaultPath = (title.replace(/[^\p{L}\p{N} _-]/gu, "_").slice(0,80) || "Komo") + ".md";
      const file = await dialog.showSaveDialog(win, { defaultPath, filters:[{name:"Markdown", extensions:["md"]}] });
      if (file.canceled || !file.filePath) return false;
      await writeFile(file.filePath, text, "utf8");
      return true;
    },
    async chooseFolder() {
      const choice = await dialog.showOpenDialog(win, { message: "选一个文件夹当笔记库", buttonLabel: "打开", properties: ["openDirectory", "createDirectory"] });
      return choice.canceled || !choice.filePaths[0] ? false : openFolder(choice.filePaths[0]);
    },
    async captureArea() {
      const page = win.webContents;
      const image = await page.capturePage();
      if (image.isEmpty()) throw Error("无法截取当前窗口");
      return image.toPNG();
    },
    async scanCodingAgents() {
      const result = await runtime.scanCodingAgents();
      publishState();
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
      publishState();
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
    iRealLibrary(id) {
      if (!isMac) throw Error("直接选曲暂时仅支持 macOS，可打开 MusicXML。");
      return readLibrary(id);
    },
    async iReal(action, data) {
      let url;
      if (action === "search") url = searchLink(data);
      else if (action === "chart") {
        url = data.sheet ? sheetLink(data.sheet, data.range, data.key, data.style)
          : chartLink(runtime.actions.songView(data.id), data.range, data.key, data.style);
      } else throw Error("未知的 iReal Pro 操作");
      try { await shell.openExternal(url); }
      catch { throw Error("未能打开 iReal Pro，请确认已在本机安装。"); }
    },
    async chooseBooks() {
      const picked=await dialog.showOpenDialog(win,{title:"添加到 Komo 笔记",message:"复制到本机的笔记文件夹，允许助手按需检索并向当前模型提供相关页面。",properties:["openFile","multiSelections"],filters:[{name:"PDF",extensions:["pdf"]}]});
      if (!picked.canceled) importBooks(picked.filePaths);
      return !picked.canceled;
    },
    async chooseStudy(chartsOnly = false) {
      const choice = await dialog.showOpenDialog(win, {
        title: chartsOnly ? "打开 iReal Pro 导出的 MusicXML" : "打开曲谱、教材、录音或视频", properties: ["openFile", "multiSelections"],
        filters: chartsOnly ? [{ name: "MusicXML", extensions: ["musicxml", "xml"] }] : [{ name: "音乐资料", extensions: [...runtime.mediaExtensions, "pdf", "txt", "tab", "gp", "gp3", "gp4", "gp5", "gp6", "gp7", "gp8", "gpx", "musicxml", "xml", "mxl"] }],
      });
      return choice.canceled ? [] : choice.filePaths;
    },
    async chooseFiles(sessionId) {
      const choice = await dialog.showOpenDialog(win, { title: "附加文件", properties: ["openFile", "multiSelections"] });
      if (choice.canceled || !choice.filePaths.length) return { files: [], songs: [] };
      return runtime.actions.attach(choice.filePaths, sessionId);
    },
    async chooseVideo(sessionId) {
      const choice = await dialog.showOpenDialog(win, { title: "选择录音或视频", properties: ["openFile"], filters: [{ name: "录音或视频", extensions: runtime.mediaExtensions }] });
      return choice.canceled ? { files: [], songs: [] } : runtime.actions.attach(choice.filePaths, sessionId);
    },
    attach: (paths, sessionId) => runtime.actions.attach(paths, sessionId),
    async songRemove(id) {
      const title = runtime.songTitle(id);
      if (title === undefined) return false;
      const { response } = await dialog.showMessageBox(win, { type: "question", message: `删除「${title}」？`, detail: "视频、谱和练习记录会一起移到废纸篓，谱面设置的每日提醒会取消，对话会留着。", buttons: ["移到废纸篓", "取消"], defaultId: 0, cancelId: 1 });
      if (response !== 0) return false;
      await shell.trashItem(runtime.songRemove(id));
      return true;
    },
    songCopy: (id) => clipboard.writeText(runtime.songText(id)),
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

  ipcMain.on("komo:reading", (event, active) => {
    if (fromDesktop(event)) reading = active === true;
  });
  // 玻璃的明暗跟着 Komo 自己选的主题，不跟系统
  ipcMain.on("komo:appearance", (event, choice) => {
    if (fromDesktop(event) && ["light", "dark", "system"].includes(choice)) nativeTheme.themeSource = choice;
  });
  ipcMain.on("komo:subscribe", (event) => {
    if (!fromDesktop(event)) return;
    subscribed = true;
    shownId = undefined;
    publishState();
    if (queuedFiles.length) publish({ openFiles: queuedFiles.splice(0) });
    if (!running) {
      running = true;
      void runtime.run().catch(showError);
    }
  });

  runtime.onSong((song) => publish({ song }));
  runtime.on((event) => {
    if (event.type === "turn_start" && event.due && notifications && !win?.isFocused()) {
      new Notification({ title: "Komo 定时任务", body: event.due.task.prompt }).show();
    }
    if (event.type === "brief" && notifications && !win?.isFocused()) {
      new Notification({ title: "今天的简报", body: event.count > 1 ? `${event.title}，还有 ${event.count - 1} 条` : event.title }).show();
    }
    if (event.type === "state") publishState(); else publish({ event });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 520,
    title: "Komo",
    icon: appIcon,
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    trafficLightPosition: isMac ? { x: 16, y: 16 } : undefined,
    titleBarOverlay: isMac ? undefined : { height: frameHeight, color: "#00000000", symbolColor: "#f5f5f5" },
    // Mac 上外壳是系统的磨砂玻璃，透出后面的桌面；底色由页面叠一层。系统开了「降低透明度」时会自己变实底
    ...(isMac ? { vibrancy:"under-window", visualEffectState:"active", backgroundColor:"#00000000" } : { backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1c20" : "#eef0f3" }),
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
  window.on("hide", () => publish({ stopTuner:true }));
  window.on("closed", () => { win = undefined; subscribed = false; });

  const page = window.webContents;
  page.on("before-input-event", (event, input) => {
    if (!reading || input.type !== "keyDown" || input.alt || !(isMac ? input.meta : input.control)) return;
    const action = zoomKeys.get(input.key) ?? zoomKeys.get(input.code);
    if (action) { event.preventDefault(); zoom(action); }
  });
  // Explicit renderer reload only. Saving a file must never steal focus or stop a turn.
  if (process.argv.includes("--komo-dev")) {
    page.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && !input.isAutoRepeat && (isMac ? input.meta : input.control)
          && input.shift && input.code === "KeyR") {
        event.preventDefault();
        page.reloadIgnoringCache();
      }
    });
  }
  page.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) { subscribed = false; reading = false; }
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

const queuedFiles = [];
app.on("open-file", (event, path) => {
  event.preventDefault();
  if (subscribed) publish({ openFiles: [path] });
  else queuedFiles.push(path);
  showWindow();
});
app.on("activate", () => { stayOpen(); showWindow(); });
app.on("second-instance", () => { stayOpen(); showWindow(); });
app.on("window-all-closed", () => { if (!isMac) app.quit(); });
let leaving, asking = false;
/** 又打开窗口就不再等着退出 */
function stayOpen() { clearInterval(leaving); leaving = undefined; }
/** 正在回答时直接退出会丢掉这一轮，先问一句；返回 true 才现在退出 */
async function mayQuit() {
  const { busy, waiting } = runtime.working();
  if (!busy) return true;
  showWindow();
  const buttons = waiting ? ["取消", "立即退出"] : ["回答完再退出", "立即退出", "取消"];
  const { response } = await dialog.showMessageBox({ type:"question", buttons, defaultId:0, cancelId:waiting ? 0 : 2,
    message:"Komo 还在回答", detail:waiting ? "它在等你确认一个操作。现在退出会中断这一轮，下次要从头重试。" : "现在退出会中断这一轮，下次要从头重试。" });
  if (response === 1) return true;
  if (waiting || response === 2) return false;
  win?.hide();
  stayOpen();
  let quiet = 0;
  leaving = setInterval(() => {
    const now = runtime.working();
    if (now.waiting) { stayOpen(); showWindow(); return; }
    // 连着几次都空闲才退，排在后面的消息也能跑完
    quiet = now.busy ? 0 : quiet + 1;
    if (quiet >= 4) { stayOpen(); quit(); }
  }, 300);
  return false;
}
app.on("before-quit", (event) => {
  if (quitting || !runtime) return;
  event.preventDefault();
  if (asking) return;
  asking = true;
  void mayQuit().then((yes) => { if (yes) quit(); }, (error) => { console.error(error); quit(); }).finally(() => { asking = false; });
});
function quit() {
  if (quitting) return;
  quitting = true;
  const timeout = setTimeout(() => app.exit(0), 3000);
  void runtime.close().catch(console.error).finally(() => {
    clearTimeout(timeout);
    app.exit(0);
  });
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => runtime ? quit() : app.quit());

/** 双击打开时没有终端里的代理变量：用系统设置里的代理，下载视频和连模型都靠它 */
async function useSystemProxy() {
  if (process.env.HTTPS_PROXY || process.env.https_proxy) return;
  const found = /^(PROXY|HTTPS|SOCKS5?) ([^;\s]+)/.exec(await session.defaultSession.resolveProxy("https://chatgpt.com/"));
  if (!found) return;
  process.env.HTTPS_PROXY = process.env.HTTP_PROXY = `${{ PROXY: "http", HTTPS: "https" }[found[1]] ?? "socks5h"}://${found[2]}`;
  process.env.NO_PROXY ||= "localhost,127.0.0.1,::1";
}

/** 单独的音乐版把歌存在「Komo Music」里，第一次打开时复制一份过来，原来的不动 */
async function bringSongs() {
  const from = join(app.getPath("appData"), "Komo Music", "songs"), to = join(app.getPath("userData"), "songs");
  if (app.commandLine.hasSwitch("user-data-dir") || existsSync(to) || !existsSync(from)) return;
  await rm(`${to}.part`, { recursive: true, force: true });
  await cp(from, `${to}.part`, { recursive: true, mode: constants.COPYFILE_FICLONE });
  await rename(`${to}.part`, to);
}

const zoomKeys = new Map([["+", "zoomIn"], ["=", "zoomIn"], ["Equal", "zoomIn"], ["-", "zoomOut"], ["Minus", "zoomOut"], ["0", "zoomLevel"]]);
function zoom(action) {
  if (!win || win.isDestroyed()) return;
  const page = win.webContents;
  if (reading) page.send("komo:update", { readerZoom: action });
  else page.zoomLevel = action === "zoomLevel" ? 0 : page.zoomLevel + (action === "zoomIn" ? 1 : -1);
}

async function start() {
  await app.whenReady();
  protocol.handle("komo", serveAsset);
  const localPage = (page, details) => page && page === win?.webContents && page.getURL() === pageUrl
    && details.isMainFrame && details.requestingUrl === pageUrl;
  session.defaultSession.setPermissionRequestHandler((page, permission, done, details) => {
    const audio = permission === "media" && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
    done(!!localPage(page, details) && (audio || permission === "clipboard-sanitized-write"));
  });
  session.defaultSession.setPermissionCheckHandler((page, permission, origin, details) =>
    !!localPage(page, details) && (permission === "clipboard-sanitized-write" ||
      (permission === "media" && details.mediaType === "audio")));
  if (isMac) {
    // Installed builds use the bundle icon, including its small-size variants.
    if (!app.isPackaged) app.dock.setIcon(appIcon);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" },
      { label: "文件", submenu: [{ label: "打开笔记文件夹…", accelerator: "Cmd+Shift+O", click: () => { win?.show(); publish({ chooseFolder:true }); } }] },
      { role: "editMenu" },
      { label: "显示", submenu: [{ role: "togglefullscreen" },
        { label: "实际大小", accelerator: "Cmd+0", click: () => zoom("zoomLevel") },
        { label: "放大", accelerator: "Cmd+Plus", click: () => zoom("zoomIn") },
        { label: "缩小", accelerator: "Cmd+-", click: () => zoom("zoomOut") }] },
      { role: "windowMenu" },
    ]));
  } else {
    const syncButtons = () => win?.setTitleBarOverlay({
      height: frameHeight, color: "#00000000", symbolColor: nativeTheme.shouldUseDarkColors ? "#f1f4f2" : "#161a14",
    });
    nativeTheme.on("updated", syncButtons);
  }
  try {
    process.loadEnvFile(join(root, ".env"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  register();
  const [{ createDesktopRuntime }, { loadShellPath }] = await Promise.all([import("../src/surfaces/desktop/runtime.ts"), import("../src/shared/shell-path.ts")]);
  await Promise.all([loadShellPath().then(useSystemProxy), bringSongs().catch((error) => console.error("没能带来以前扒的歌：", error))]);
  runtime = await createDesktopRuntime(app.getPath("userData"), (url) => session.defaultSession.resolveProxy(url));
  wireRuntime();
  await createWindow();
}

if (app.requestSingleInstanceLock()) void start().catch(showError);
else app.quit();
