// 用独立 Electron 用户目录运行，命令见 docs/desktop.md。计时仅供对照，断言只检查行为。
import { app } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { register } from "tsx/esm/api";

const tmp = app.getPath("userData");
if (!app.commandLine.hasSwitch("user-data-dir") || !basename(tmp).startsWith("komo-test-")) {
  throw Error("请使用独立的 komo-test- 临时目录");
}
process.env.KOMO_DATA_DIR = join(tmp, "data");
process.env.LANGFUSE_HOST = process.env.LANGFUSE_SECRET_KEY = process.env.KOMO_MCP_CONFIG = "";

const id = "1234abcd", dir = join(tmp, "songs", id);
mkdirSync(dir, { recursive: true });
const score = {
  beats: Array.from({ length: 420 }, (_, i) => i), firstBeat: 0, beatsPerBar: 4, bpm: 60,
  notes: Array.from({ length: 1500 }, (_, i) => ({ id: i, beat: i / 4, string: i % 6 + 1, midi: 65, sure: 1 })),
  chords: [], tuning: [64, 59, 55, 50, 45, 40], capo: 0,
};
writeFileSync(join(dir, "song.json"), JSON.stringify({
  id, title: "练习视频", createdAt: Date.now(), source: { kind: "file" }, video: { state: "error", error: "测试曲谱" },
  chords: { state: "done" }, tab: { state: "done" }, segmentsDone: [], score,
}), { flag: "wx" });

register();
const { SessionStore } = await import("../src/runtime/session.ts");
const store = new SessionStore();
const user = (content) => ({ role: "user", content, timestamp: Date.now() });
store.create().appendMessages([user("周末计划"), user("带吉他去工作室")]);
store.create().appendMessages(Array.from({ length: 600 }, (_, i) => i % 2 ? {
  role: "assistant", timestamp: Date.now(),
  content: [{ type: "text", text: "**今日练习安排**\n\n- 检查左手动作与节拍，关注第 5–8 小节。\n- 对照视频记录速度。\n\n" + i }],
  usage: { input: 100, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 130 },
} : user("练习记录 " + i + " 请回顾今天的练习计划")));

async function measure() {
  const $ = (id) => document.getElementById(id);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(ok) {
    const end = performance.now() + 5000;
    while (!ok()) {
      if (performance.now() > end) throw Error("超时 " + ok);
      await frame();
    }
  }
  async function open(title) {
    const start = performance.now();
    [...document.querySelectorAll("#sessions .row")].find((b) => b.textContent.includes(title)).click();
    await until(() => $("pillThread").textContent.includes(title));
    await frame();
    return Math.round(performance.now() - start);
  }
  await until(() => document.querySelector("#sessions .row"));
  await sleep(500);
  const switches = [];
  for (let i = 0; i < 3; i++) {
    await open("周末");
    await sleep(250);
    switches.push(await open("练习记录"));
    await sleep(300);
  }
  const start = performance.now();
  for (let i = 0; i < 120; i++) {
    $("input").value += "练";
    $("input").dispatchEvent(new Event("input"));
  }
  const input = Math.round(performance.now() - start);
  const messages = () => $("log").querySelectorAll(".msg").length;
  const initial = messages();
  const opened = performance.now();
  document.querySelector("#songs .row").click();
  await until(() => document.querySelectorAll("[data-note]").length >= 80);
  await frame();
  const score = Math.round(performance.now() - opened);
  await sleep(400);
  const clicked = performance.now();
  for (let i = 0; i < 80; i++) {
    document.querySelector('[data-note="' + i + '"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  const selection = Math.round(performance.now() - clicked);
  if (document.querySelectorAll(".note.on").length !== 1) throw Error("选中音符数量异常");
  $("tab").scrollTop = $("tab").scrollHeight;
  await until(() => document.querySelector('[data-note="1499"]'));
  $("songClose").click();
  await sleep(200);
  $("scroller").scrollTop = 0;
  await frame();
  const more = $("olderMessages"), anchor = more.nextElementSibling;
  const top = anchor.getBoundingClientRect().top;
  more.click();
  await sleep(250);
  const shift = Math.round(anchor.getBoundingClientRect().top - top);
  if (Math.abs(shift) > 2 || messages() !== initial * 2) throw Error("历史分页或滚动位置异常");
  while ($("olderMessages")) {
    $("olderMessages").click();
    await frame();
  }
  if (!$("log").textContent.includes("练习记录 0 请回顾") || messages() !== 600) throw Error("历史不完整");
  return { switches, input, score, selection, initial, total: messages(), shift };
}

setTimeout(() => app.exit(2), 45000);
app.once("browser-window-created", (_, window) => {
  window.webContents.setBackgroundThrottling(false);
  window.webContents.once("did-finish-load", async () => {
    try {
      console.log(await window.webContents.executeJavaScript("(" + measure.toString() + ")()"));
      app.exit(0);
    } catch (error) {
      console.error(error.message);
      app.exit(1);
    }
  });
});
await import("../electron/main.mjs");
