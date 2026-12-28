import assert from "node:assert/strict";
import { test } from "node:test";
import { queries, rank, searchVideos, type Found } from "../src/music/search.js";

// 2026-12-27 从 YouTube 搜到的真实结果，次序照原样：标题、频道、秒数、播放量、是否认证
const list = (...rows: [string, string, number, number, boolean?][]): Found[] => rows.map(([title, channel, duration, views, verified]) => ({ url: title, title, channel, duration, views, verified: !!verified }));
const jam = list(
  ["I Guess I Just Feel Like by John Mayer - Backing Track Solo (No humming)", "Alex Basha", 592, 514378],
  ["Making “I Guess I Just Feel Like” - Over 7 Minutes of Guitar Solos", "John Mayer", 462, 2290766, true],
  ["John Mayer | \"I Guess I Just Feel Like\" Guitar Jam", "DaveDevlinMusic", 111, 7927],
  ["John Mayer - I Guess I Just Feel Like (Official Audio)", "John Mayer", 288, 792927, true],
  ["The secret behind the 'I Guess I Just Feel Like' Solo Tone!", "John Mayer Gear", 308, 36650],
  ["💥🎸10 min Jamming solo guitar backing track from I Guess I Just Feel Like by John Mayer", "MSCHGuitar", 646, 92739],
  ["John Mayer Best Playlist | Coffee Shop, Work & Relaxing Vibes", "Tongseng Sendal", 4238, 664238],
);
const top = (found: Found[], n: number) => found.slice(0, n).map((v) => v.title);

test("要 jam 版：本人的和真 jam 排前面，伴奏、纯音频、讲音色的靠后", () => {
  const found = rank([jam], { artist: "John Mayer", song: "I Guess I Just Feel Like", version: "jam" });
  assert.deepEqual(new Set(top(found, 2)), new Set([jam[1].title, jam[2].title]));
  assert.deepEqual(found.find((v) => v.title === jam[1].title)!.labels, ["artist's own channel", "solo"]);
  assert.equal(found.some((v) => v.duration! > 720), false);
});

test("点名要伴奏就不扣分；全都太长时照样给出来", () => {
  assert.match(rank([jam], { artist: "John Mayer", song: "I Guess I Just Feel Like", version: "backing track" })[0].title, /backing track/i);
  const long = list(["Guthrie Govan Live at Tone Merchants [Full Concert]", "thrakkattack", 4827, 267750]);
  assert.equal(rank([long], { artist: "Guthrie Govan" }).length, 1);
});

test("中文歌名按整段比；同一个视频在几种问法里都有，只留一条", () => {
  const rows = list(["周杰倫 擱淺 solo cover", "嚕嚕安的殘忍學校", 45, 4323], ["晴天-周杰伦-fingerstyle guitar by 杨楚骁", "楊楚驍JackYang", 292, 616055], ["补习老师表演弹吉他 —— 周杰伦  晴天", "Hao3D", 168, 9531]);
  const found = rank([rows, rows], { artist: "周杰伦", song: "晴天", version: "指弹" });
  assert.equal(found.length, 3); assert.equal(found[0].title, rows[1].title); assert.equal(found[2].title, rows[0].title);
});

test("本人频道要名字对得上，粉丝频道不算", () => {
  const rows = list(["Blackbird", "The Beatles Performances", 131, 9, true], ["Blackbird (Remastered)", "The Beatles", 140, 9, true], ["Blackbird", "TheBeatles France", 140, 9]);
  assert.deepEqual(rank([rows], { artist: "The Beatles", song: "Blackbird" }).filter((v) => v.labels[0]).map((v) => v.channel), ["The Beatles"]);
});

test("三种问法不重样，只有歌手也能搜", () => {
  assert.deepEqual(queries({ artist: "Guthrie Govan" }), ["Guthrie Govan guitar live", "Guthrie Govan guitar", "Guthrie Govan guitar cover tab"]);
});

test("歌名直接查询，快结果不等慢线路，取消会传给搜索进程", async () => {
  const wanted = { song: " 晴天 " };
  assert.equal(queries(wanted)[0], "晴天");
  let cancelled = 0;
  const results = await searchVideos(wanted, async (q, signal) => {
    if (q === "晴天") return list(["晴天", "现场", 215, 900]);
    return new Promise((_, reject) => signal.addEventListener("abort", () => { cancelled++; reject(signal.reason); }));
  }, undefined, 2000, 10);
  assert.equal(results[0].title, "晴天");
  assert.equal(cancelled, 2);
});

test("部分请求报错、其余为空时保留原因；用户取消不返回部分结果", async () => {
  await assert.rejects(searchVideos({ song: "夜曲" }, async (q) => {
    if (q === "夜曲") throw new Error("network unavailable");
    return [];
  }), /network unavailable/);
  const cancel = new AbortController();
  await assert.rejects(searchVideos({ song: "夜曲" }, async () => {
    cancel.abort();
    return jam;
  }, cancel.signal), /abort/i);
});
