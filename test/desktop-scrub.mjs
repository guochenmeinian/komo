// Run with a fresh Electron profile and ffmpeg on PATH. See docs/desktop.md.
import { app } from "electron";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { register } from "tsx/esm/api";

const tmp = app.getPath("userData");
if (!app.commandLine.hasSwitch("user-data-dir") || !basename(tmp).startsWith("komo-test-")) throw Error("Use an isolated komo-test- profile");
process.env.KOMO_DATA_DIR = join(tmp, "data");
process.env.LANGFUSE_HOST = process.env.LANGFUSE_SECRET_KEY = process.env.KOMO_MCP_CONFIG = "";
const id = "1234abcd", dir = join(tmp, "songs", id), done = { state: "done" };
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "song.json"), JSON.stringify({
  id, title: "Scrub test", createdAt: Date.now(), source: { kind: "file" }, video: done, chords: done, tab: done, segmentsDone: [],
  score: {
    beats: Array.from({ length: 82 }, (_, i) => i), firstBeat: 0, beatsPerBar: 4, bpm: 60,
    notes: Array.from({ length: 324 }, (_, i) => ({
      id: i, beat: i / 4, string: i % 6 + 1, midi: [64,59,55,50,45,40][i % 6] + i % 9, sure: 1,
    })), key: "A minor", chords: [], tuning: [64, 59, 55, 50, 45, 40], capo: 0,
  },
}), { flag: "wx" });
execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=size=1280x720:rate=30:duration=81",
  "-c:v", "libx264", "-g", "120", "-preset", "ultrafast", join(dir, "video.mp4")]);

async function exercise(wc) {
  const js = (s) => wc.executeJavaScript(s, true);
  const until = async (s) => {
    for (let i = 0; i < 100; i++) {
      if (await js(s)) return;
      await sleep(50);
    }
    throw Error("Timeout waiting for " + s);
  };
  const box = (selector) => js(`document.querySelector('${selector}').getBoundingClientRect().toJSON()`);
  const mouse = (type, b, fraction = 0.5) => wc.sendInputEvent({
    type, x: Math.round(b.x + b.width * fraction), y: Math.round(b.y + b.height / 2),
    button: "left", clickCount: 1, modifiers: type === "mouseMove" ? ["leftButtonDown"] : [],
  });
  await until('!!document.querySelector("#songs .row")');
  assert.ok(await js('document.querySelector("#stage").hidden && document.querySelector("#library").hidden'));
  await js('document.querySelector("#toggleLibrary").click(); document.querySelector("#songs .row").click()');
  await until('document.querySelector("#video").duration === 81 && !!document.querySelector(".measure .sounding")');
  await js('window.v = document.querySelector("#video"); v.muted = true; window.seeks = 0; v.onseeking = () => seeks++; void 0');
  await sleep(300);
  assert.equal((await box("#chat")).width, 0);
  const lane = await box("#lane");
  mouse("mouseDown", lane, .38);
  mouse("mouseMove", lane, .78);
  mouse("mouseUp", lane, .78);
  await until('document.querySelector("#practiceStatus").textContent.includes("Bars 1–2")');
  await js('document.querySelector("#loopBars").click(); v.play()');
  await until('v.currentTime > .3 && document.querySelector(".finger:not([hidden])").textContent !== "0"');
  await js("v.pause()");
  await sleep(100);
  assert.ok(await js('document.querySelector(".finger:not([hidden])").textContent === document.querySelector(".sounding").textContent'));
  await js('document.querySelector("#askKomo").click()');
  await until('document.querySelector("#chat").offsetWidth > 0');
  await js('document.querySelector("#sheet").click()');
  await until('!!document.querySelector("[data-bar]")');
  await sleep(250);
  const first = await box('[data-bar="1"] .hit'), second = await box('[data-bar="2"] .hit');
  mouse("mouseDown", first);
  mouse("mouseMove", second);
  mouse("mouseUp", second);
  await until('document.querySelector("#practiceStatus").textContent.includes("Bars 1–2")');
  await js(`document.querySelector('[data-pick="3"]').dispatchEvent(new MouseEvent("click",{bubbles:true})); v.play()`);
  await until("v.currentTime >= 8 && !v.seeking");
  const slider = await box("#seek");
  const before = await js("seeks");
  mouse("mouseDown", slider, .1);
  for (let i = 1; i <= 45; i++) {
    mouse("mouseMove", slider, .1 + .7 * i / 45);
    await sleep(9);
  }
  mouse("mouseUp", slider, .8);
  await sleep(500);
  const after = await js('({ time: v.currentTime, seeks, playing: !v.paused, loop: !document.querySelector("#loopBars").hidden })');
  console.log(after);
  assert.ok(after.time > 63 && after.time < 68 && after.playing && !after.loop);
  assert.ok(after.seeks - before < 20);
  await js("v.pause()");
  mouse("mouseDown", slider, .8);
  mouse("mouseMove", slider, .35);
  mouse("mouseUp", slider, .35);
  await until("v.paused && !v.seeking && Math.abs(v.currentTime - 28) < 2");
  const checkCursor = async () => {
    await sleep(150);
    const head = await box(".playhead"), tab = await box("#tab");
    assert.ok(head.top >= tab.top - 1 && head.bottom <= tab.bottom + 1, "Playhead left the viewport");
  };
  await checkCursor();
  const grip = await box("#chatGrip"), chat = await box("#chat");
  mouse("mouseDown", grip);
  mouse("mouseMove", { ...grip, x: grip.x - 100 });
  mouse("mouseUp", { ...grip, x: grip.x - 100 });
  await sleep(200);
  assert.ok((await box("#chat")).width > chat.width + 90);
  await checkCursor();
  await js('document.querySelector("#askKomo").click()');
  await checkCursor();
  assert.equal((await box("#chat")).width, 0);
  await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"e",metaKey:true,bubbles:true}))');
  await until('document.querySelector("#chat").offsetWidth > 0');
  assert.ok((await box("#chat")).width > chat.width + 90);
  await checkCursor();
  assert.ok(await js("v.paused && Math.abs(v.currentTime - 28) < 2"));
  await js('document.querySelector("#songClose").click()');
  assert.ok(await js('document.querySelector("#stage").hidden && v.paused'));
  await js('document.querySelector(".tab-label").click()');
  await until("v.readyState >= 1 && !v.seeking && Math.abs(v.currentTime - 28) < 2");
  assert.ok(await js('v.paused && !document.querySelector("#tab").hidden'));
}

register();
setTimeout(() => app.exit(2), 25000);
app.once("browser-window-created", (_, w) => {
  w.webContents.setBackgroundThrottling(false);
  w.webContents.once("did-finish-load", () => exercise(w.webContents).then(() => app.exit(0), (error) => {
    console.error(error);
    app.exit(1);
  }));
});
await import("../electron/main.mjs");
