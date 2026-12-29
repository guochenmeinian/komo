/**
 * 生成能双击打开的 Komo.app（npm run app）。
 * 里面是一份 Electron 加几行启动代码，真正的程序还在这个项目里，所以改了代码重开就生效；
 * 只有挪了项目文件夹或升级了 Electron 才要重新生成。
 */
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.platform !== "darwin") throw new Error("只支持 macOS");
const root = dirname(dirname(fileURLToPath(import.meta.url))), ID = "local.komo.music";
const run = (command, ...args) => execFileSync(command, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
let folder = "/Applications";
try { accessSync(folder, constants.W_OK); } catch { folder = join(homedir(), "Applications"); mkdirSync(folder, { recursive: true }); }
const target = join(folder, "Komo.app"), work = mkdtempSync(join(tmpdir(), "komo-app-")), built = join(work, "Komo.app");

try {
  // 同名的应用不是这个脚本生成的就不碰
  if (existsSync(target) && run("plutil", "-extract", "CFBundleIdentifier", "raw", join(target, "Contents/Info.plist")).trim() !== ID) throw new Error(`${target} 已经存在，而且不是这里生成的，没有覆盖`);
  run("cp", "-Rc", join(root, "node_modules/electron/dist/Electron.app"), built);
  const contents = join(built, "Contents"), resources = join(contents, "Resources"), plist = join(contents, "Info.plist");
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const [key, value] of Object.entries({ NSMicrophoneUsageDescription: "调音器使用麦克风在本机检测吉他音高。", CFBundleName: "Komo", CFBundleDisplayName: "Komo", CFBundleIdentifier: ID, CFBundleIconFile: "komo.icns", CFBundleShortVersionString: version, CFBundleVersion: version })) run("plutil", "-replace", key, "-string", value, plist);

  const documents = [
    { CFBundleTypeName: "Komo score", CFBundleTypeExtensions: ["tab", "gp", "gp3", "gp4", "gp5", "gp6", "gp7", "gp8", "gpx", "musicxml", "mxl"] },
    { CFBundleTypeName: "PDF or video", LSItemContentTypes: ["com.adobe.pdf", "public.movie"] },
  ].map(item => ({ ...item, CFBundleTypeRole: "Viewer", LSHandlerRank: "Alternate" }));
  run("plutil", "-replace", "CFBundleDocumentTypes", "-json", JSON.stringify(documents), plist);
  const icons = join(work, "komo.iconset");
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) for (const scale of [1, 2]) run("sips", "-z", String(size * scale), String(size * scale), join(root, "electron/komo.png"), "--out", join(icons, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`));
  run("iconutil", "-c", "icns", icons, "-o", join(resources, "komo.icns"));

  mkdirSync(join(resources, "app"));
  writeFileSync(join(resources, "app/package.json"), JSON.stringify({ name: "komo", version, type: "module", main: "main.mjs" }));
  writeFileSync(join(resources, "app/main.mjs"), `import { app, dialog } from "electron";
try { await import(${JSON.stringify(pathToFileURL(join(root, "electron/main.mjs")).href)}); }
catch (error) {
  await app.whenReady();
  dialog.showErrorBox("Komo 打不开", "读不到项目文件夹：\\n" + ${JSON.stringify(root)} + "\\n\\n如果挪过位置，在新位置运行 npm run app；如果刚才拒绝了访问桌面，到「系统设置 → 隐私与安全性 → 文件与文件夹」里允许 Komo。\\n\\n" + error.message);
  app.exit(1);
}
`);
  // 带着 Finder 附加信息签不了名
  run("xattr", "-cr", built);
  run("codesign", "--force", "--deep", "--sign", "-", built);
  rmSync(target, { recursive: true, force: true });
  try { renameSync(built, target); } catch { run("cp", "-Rc", built, target); }
  console.log(`好了：${target}`);
} finally { rmSync(work, { recursive: true, force: true }); }
