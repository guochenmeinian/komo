import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Analysis } from "../src/music/audio.js";
import type { Ask, AskOptions } from "../src/music/codex.js";
import { Studio, type Tools } from "../src/music/studio.js";
import { openSong, songTools, stopWaiting } from "../src/music/tools.js";
import { riskOf } from "../src/tools/permission.js";

const analysis: Analysis = { duration: 40, bpm: 120, beats: Array.from({ length: 80 }, (_, i) => i / 2), onsets: Array.from({ length: 80 }, (_, i) => ({ time: i / 2, strength: 0.5, pitches: [{ midi: 60, weight: 1 }] })) };
const kind = (o: AskOptions) => { const p = (o.schema as any).properties; return p.capo ? "chords" : "tab"; };
const firstOnset = (o: AskOptions) => Number(/\n(\d+) \| /.exec((o.input[0] as any).text)![1]);
const harmony = { bpm: 120, beatsPerBar: 4, firstDownbeat: 0, key: "C major", capo: 0, tuning: [64, 59, 55, 50, 45, 40], chords: [{ onset: 0, name: "C" }, { onset: 4, name: "G" }] };

function setup(t: TestContext, answer: (o: AskOptions) => unknown, staticCover?: Tools["media"]["staticCover"]) {
  const dir = mkdtempSync(join(tmpdir(), "komo-")), source = join(dir, "in.mp4");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(source, "x");
  const tools: Tools = {
    ask: (async (o: AskOptions) => answer(o)) as Ask, analyze: async () => analysis,
    media: { staticCover, download: async (_u, d) => { writeFileSync(join(d, "video.mp4"), "x"); return "标题"; }, importFile: async (_p, d) => { writeFileSync(join(d, "video.mp4"), "x"); }, cutAudio: async () => "", grabFrames: async () => [], search: async (q) => [{ url: "https://www.youtube.com/watch?v=82Bx4OfWQ_Q", title: q, channel: "John Mayer", duration: 462 }, { url: "https://www.youtube.com/watch?v=mtKIsvYbdDs", title: "课", channel: "J", duration: 836 }] },
  };
  const open = () => new Studio(join(dir, "songs"), tools);
  return { studio: open(), open, source };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 5)); } assert.fail("等不到"); };
const note = (o: AskOptions) => ({ notes: [{ onset: firstOnset(o), midi: 60, string: 2, sure: 0.9 }] });

test("和弦、六线谱同时跑；等的人停下来，任务照跑", async (t) => {
  const started: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { studio, source } = setup(t, async (o) => { started.push(kind(o)); await gate; return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source });
  await until(() => started.includes("chords") && started.filter((k) => k === "tab").length >= 2);
  const stop = new AbortController(), waiting = studio.settled(id, stop.signal);
  stop.abort();
  await assert.rejects(waiting, /停止等待/);
  assert.equal(studio.get(id)!.tab.state, "running");
  release();
  await studio.settled(id);
  assert.equal(studio.get(id)!.tab.state, "done");
  assert.equal(studio.get(id)!.score!.chords.length, 2);
  assert.ok(studio.get(id)!.score!.notes.every(n => n.sure < .6));
});

test("一段失败不影响其他段，重试只补失败的那段，和弦不重跑", async (t) => {
  let broken = true;
  const calls: string[] = [];
  const { studio, open, source } = setup(t, (o) => { calls.push(kind(o)); if (kind(o) === "chords") return harmony; if (broken && firstOnset(o) === 0) throw new Error("断网"); return note(o); });
  const id = studio.add({ path: source });
  await until(() => studio.get(id)!.tab.state === "error" && !studio.list()[0].busy);
  const before = studio.get(id)!.score!.notes.length;
  assert.ok(before >= 1); assert.match(studio.get(id)!.tab.error!, /1 段.*断网/);
  broken = false; calls.length = 0;
  const again = open(); // 重开应用后也能接着补
  await until(() => !studio.list()[0].busy);
  again.retry(id);
  await until(() => again.get(id)!.tab.state === "done");
  assert.deepEqual(calls, ["tab"]);
  assert.equal(again.get(id)!.score!.notes.length, before + 1);
});

/** 像引擎那样调用一个工具 */
const caller = (studio: Studio, sessionId = "aaaaaaaa") => {
  const tools = songTools({ studio, sessionId: () => sessionId });
  return async (name: string, args: Record<string, unknown> = {}) => String(await tools.find((x) => x.name === name)!.run(args, { now: () => new Date() }));
};

test("助手的工具：扒完再答，看谱、改谱、撤销、循环都用当前这首", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const call = caller(studio), seen: unknown[] = [];
  studio.on("open", (...e) => seen.push(e)); studio.on("loop", (...e) => seen.push(e));
  const done = await call("song_transcribe", { source });
  const id = studio.list()[0].id;
  assert.match(done, new RegExp(`^song ${id}: "in"\n120 BPM.*key C major`)); assert.match(done, /tab done\nchords by bar: 1: C \| 2: G\n/);
  assert.deepEqual(seen, [[id, "aaaaaaaa"]]);
  const before = studio.get(id)!.score!.notes;
  assert.match(await call("song_edit", { edits: [{ bar: 1, notes: [{ beat: 1, string: 5, fret: 3 }] }] }), /\n1 \| .* \| 1:5\/3$/);
  assert.equal(studio.get(id)!.score!.notes[0].midi, 48);
  assert.equal((await call("song_read", { from_bar: 1, to_bar: 1 })).split("\n\n")[1].split("\n").length, 1);
  assert.equal(await call("song_loop", { from_bar: 1, to_bar: 999 }), `looping bars 1-21`);
  await call("song_edit", { undo: true });
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  await assert.rejects(call("song_edit", { edits: [{ bar: 1, notes: [{ beat: 1, string: 9, fret: 3 }] }] }), /按不出/);
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  await assert.rejects(caller(studio, "bbbbbbbb")("song_read"), /no song is open/);
  studio.editNote(id, before[0].id, { fret: 3 });
  assert.equal(studio.get(id)!.score!.notes[0].midi, 62);
  studio.editNote(id, before[0].id, null);
  assert.equal(studio.get(id)!.score!.notes.length, before.length - 1);
});

test("等扒谱时用户又说话：工具马上回来，任务照跑；说错了视频能停", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const { studio, source } = setup(t, async (o) => { await gate; o.signal?.throwIfAborted(); return kind(o) === "chords" ? harmony : note(o); });
  const call = caller(studio), waiting = call("song_transcribe", { source });
  await until(() => studio.list()[0]?.busy);
  stopWaiting(studio, "bbbbbbbb"); // 别的对话插话不影响
  assert.equal(await Promise.race([waiting, new Promise((r) => setTimeout(() => r("还在等"), 30))]), "还在等");
  stopWaiting(studio, "aaaaaaaa");
  assert.match(await waiting, /Still running in the background/);
  const { id } = studio.list()[0];
  assert.equal(studio.isBusy(id), true);
  assert.equal(await call("song_stop"), `stopped ${id}`);
  release();
  await studio.settled(id);
  assert.equal(studio.get(id)!.tab.error, "已停止");
  assert.equal(await call("song_stop"), `${id} was not running`);
  assert.match(await call("song_transcribe", { source: "https://www.youtube.com/results?search_query=x" }).catch((e) => e.message), /song_search/);
  assert.equal(await call("song_search", { artist: "John Mayer", version: "jam" }), "https://www.youtube.com/watch?v=82Bx4OfWQ_Q | 7:42 | John Mayer | John Mayer jam | [jam]"); // 太长的不给
  await assert.rejects(call("song_search", { version: "jam" }), /song or artist/);
});

test("<context> 里写着开着的歌和选中的小节；重扒要先问", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  assert.match(openSong(studio, "aaaaaaaa")!.progress, /tab done$/); // 加进来就算打开了
  assert.equal(openSong(studio, "bbbbbbbb"), undefined);
  studio.show("aaaaaaaa", id, { from: 2, to: 3 }, { seconds: 3.25, rate: 0.83 });
  assert.deepEqual(openSong(studio, "aaaaaaaa")!.playback,{seconds:3.25,rate:0.83});
  const open = openSong(studio, "aaaaaaaa")!;
  assert.equal(open.id,id);
  assert.match(open.facts,/120 BPM/);
  assert.deepEqual(open.selection,{from:2,to:3});
  studio.remove(id);
  assert.equal(openSong(studio, "aaaaaaaa"), undefined);
  const tool = songTools({ studio, sessionId: () => "aaaaaaaa" }).find((x) => x.name === "song_transcribe")!;
  assert.equal(riskOf(tool, { source: "x" }), "write"); assert.equal(riskOf(tool, { song: id, redo: true }), "destructive");
});

test("听原声：把选的几小节和问题交给模型，剪出来的声音用完就删", async (t) => {
  let asked: AskOptions | undefined;
  const { studio, source } = setup(t, (o) => { if ((o.schema as any).properties.answer) { asked = o; return { answer: "是 G" }; } return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source });
  await studio.settled(id);
  assert.equal(await studio.listen(id, { from: 2, to: 3 }, "低音是什么"), "是 G");
  assert.match((asked!.input[0] as any).text, /bars 2-3[\s\S]*低音是什么/); assert.equal(asked!.input[1].type, "localAudio");
  await assert.rejects(studio.listen(id, { from: 5, to: 2 }, "?"), /小节/);
});

test("只收 YouTube 和本地媒体文件；同一个链接不重复建", (t) => {
  const { studio } = setup(t, () => { throw new Error("x"); });
  assert.throws(() => studio.add({ url: "https://bilibili.com/video/1" }), /YouTube/);
  assert.throws(() => studio.add({ path: "/a/b.xyz" }), /视频文件/);
  const id = studio.add({ url: "youtu.be/jNQXAC9IVRw" });
  assert.equal(studio.add({ url: "https://www.youtube.com/watch?v=jNQXAC9IVRw" }), id);
  const dir = studio.remove(id);
  assert.ok(existsSync(dir)); assert.equal(studio.list().length, 0);
});

test("重新扒谱：旧谱清掉、全部重跑", async (t) => {
  const calls: string[] = [];
  const { studio, source } = setup(t, (o) => { calls.push(kind(o)); return kind(o) === "chords" ? harmony : note(o); });
  const id = studio.add({ path: source }), done = () => studio.get(id)!.tab.state === "done" && studio.get(id)!.chords.state === "done" && !studio.list()[0].busy;
  await until(done); await new Promise((r) => setTimeout(r, 20));
  const count = studio.get(id)!.score!.notes.length;
  calls.length = 0; studio.redo(id);
  await until(() => calls.length >= 3 && done());
  assert.ok(calls.includes("chords") && calls.includes("tab"));
  assert.equal(studio.get(id)!.score!.notes.length, count);
});

test("共享曲谱时会话选区独立，关闭后不再隐式操作上次的歌", async (t) => {
  const { studio, source } = setup(t, (o) => kind(o) === "chords" ? harmony : note(o));
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  studio.show("bbbbbbbb", id, { from: 4, to: 6 });
  assert.deepEqual(openSong(studio, "bbbbbbbb")!.selection,{from:4,to:6});
  assert.equal(openSong(studio, "aaaaaaaa")!.selection,undefined);
  assert.equal(studio.get(id)?.sessionId, "aaaaaaaa");
  studio.show("aaaaaaaa", null);
  await assert.rejects(caller(studio)("song_read"), /no song is open/);
  assert.match(await caller(studio, "bbbbbbbb")("song_read"), /tab done/);
});

test("只重扒选中的小节：别处不动，技巧记下来，能撤销", async (t) => {
  let again = false, asked = "";
  const { studio, source } = setup(t, (o) => {
    if (kind(o) === "chords") return harmony;
    if (!again) return note(o);
    asked = (o.input[0] as any).text;
    return { notes: [{ onset: firstOnset(o), midi: 62, string: 2, sure: 0.9, bend: 2, tech: ["vibrato", "没有这种"] }] };
  });
  const id = studio.add({ path: source }, "aaaaaaaa");
  await studio.settled(id);
  studio.edit(id, [{ bar: 1, notes: [{ beat: 1, string: 1, fret: 3, tech: ["slide"] }], chords: null }, { bar: 3, notes: [{ beat: 2, string: 1, fret: 5 }], chords: null }]);
  const before = studio.get(id)!.score!.notes;
  again = true;
  const said = await caller(studio)("song_rehear", { from_bar: 3, to_bar: 4, hint: "第 3 小节是推弦" });
  assert.match(said, /3 \| .*2\/3\(bend2,vibrato\)/);
  assert.match(asked, /第 3 小节是推弦/); assert.match(asked, /bars 3-4/);
  const after = studio.get(id)!.score!;
  assert.deepEqual(after.notes[0].tech, ["slide"]);
  assert.ok(!after.notes.some((n) => n.beat >= 8 && n.beat < 16 && n.midi !== 62));
  studio.undoEdit(id);
  assert.deepEqual(studio.get(id)!.score!.notes, before);
  await assert.rejects(studio.rehear(id, { from: 99, to: 99 }), /小节/);
  await caller(studio)("song_rehear", {});
  assert.ok(studio.get(id)!.score!.notes.every((n) => n.midi === 62), "不给小节就重听整首");
});

test("网络静态封面只播放，不请求模型；重开后保持跳过状态", async t => {
  let calls = 0;
  const { studio, open } = setup(t, () => { calls++; }, async () => true);
  const id = studio.add({ url: "youtu.be/jNQXAC9IVRw" });
  await studio.settled(id);
  const saved = open().view(id)!;
  assert.equal(calls, 0);
  assert.equal(saved.hasVideo, true);
  assert.equal(saved.staticImage, true);
  assert.equal(saved.score, undefined);
  assert.equal(saved.chords.state, "skipped");
  assert.equal(saved.tab.state, "skipped");
});

test("分段进度来自完成的段数", async t => {
  const { studio, source } = setup(t, o => kind(o) === "chords" ? harmony : note(o), async () => false);
  const totals = new Set<number>();
  studio.on("change", id => {
    const song = studio.get(id)!;
    const total = song.tab.total;
    if (!total) return;
    totals.add(total);
    assert.equal(song.tab.progress, Math.round(100 * song.segmentsDone.length / total));
  });
  const id = studio.add({ path: source });
  await studio.settled(id);
  assert.deepEqual([...totals], [studio.get(id)!.segmentsDone.length]);
  assert.equal(studio.get(id)!.tab.state, "done");
});

test("听长片段按完整小节拆分，结果按顺序标范围",async t=>{
  let calls=0;
  const {studio,source}=setup(t,o=>(o.schema as any).properties.answer ? {answer:"检查"+(++calls)} : kind(o)==="chords"?harmony:note(o));
  const id=studio.add({path:source});
  await studio.settled(id);
  studio.get(id)!.score!.beats=Array.from({length:160},(_,i)=>i/2);
  assert.equal(await studio.listen(id,{from:1,to:40},"检查节奏"),"小节 1–30：检查1\n小节 31–40：检查2");
});

test("本地录音和静态画面视频只跑和弦识别，重开仍可读取结果", async t=>{
  for (const ext of ["mp3","wav","m4a","mp4"]) {
    const calls:string[]=[];
    const {studio,open,source}=setup(t,o=>{
      calls.push(kind(o));
      assert.ok(o.input.some(i=>i.type==="localAudio"));
      assert.ok(!o.input.some(i=>i.type==="localImage"));
      return harmony;
    },async()=>true);
    const id=studio.add({path:source.replace(/mp4$/,ext)},"practice");
    await studio.settled(id);
    const song=open().view(id)!;
    assert.deepEqual(calls,["chords"]);
    assert.equal(song.tab.state,"skipped");
    assert.equal(song.chords.state,"done");
    assert.equal(song.score!.notes.length,0);
    assert.equal(song.score!.chords.length,2);
    assert.equal(studio.list()[0].playbackOnly,false);
    await assert.rejects(studio.rehear(id,{from:1,to:1}),/画面/);
  }
});

test("找不到曲目只查一次，重开续接、缩小范围、保存和验收都绑定当前任务", async t=>{
  const {BackingTasks}=await import("../src/music/backing-task.js");
  const {musicDesk}=await import("../src/music/desk.js");
  const {studio,source}=setup(t,()=>harmony);
  const dir=mkdtempSync(join(tmpdir(),"komo-backing-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let tasks=new BackingTasks(dir,studio);
  writeFileSync(join(dir,"legacy.json"),JSON.stringify({id:"old",title:"练习",phase:"waiting",source:"此前选择过",waitingFor:"请上传"}));
  assert.match(tasks.current("legacy")!.waitingFor!,/先问/);
  const events:string[]=[];
  let file="other.musicxml";
  const connect=()=>{
    const desk=musicDesk(tasks);
    desk.connect(e=>{
      events.push(e.action);
      if(e.action==="library") desk.reply(e.request,JSON.stringify({count:0,matches:[]}));
      if(e.action==="create") {
        assert.deepEqual(e.args.sections,[{name:"A",bars:["1:G","-"]}]);
        desk.reply(e.request,JSON.stringify({saved:"练习",file:"练习.musicxml",totalBars:2}));
      }
      if(e.action==="score") desk.reply(e.request,JSON.stringify({title:"练习",file,totalBars:2,revision:"v1"}));
    });
    return desk.tools(()=>"session");
  };
  let tools=connect();
  const run=async (name:string,args:Record<string,unknown>)=>JSON.parse(String(await tools.find(t=>t.name===name)!.run(args,{now:()=>new Date()})));
  const start=()=>run("backing_task",{action:"start",title:"练习"});
  const {task}=await start();
  assert.equal(task.phase,"waiting");
  assert.match(task.waitingFor,/先问/);
  assert.deepEqual(events,[]);
  const choose=(origin:string)=>run("backing_task",{action:"choose",id:task.id,origin});
  await assert.rejects(run("backing_task",{action:"wait",id:task.id,waitingFor:"请上传"}),/先问/);
  await choose("local");
  assert.deepEqual(events,["library"]);
  await choose("web");
  const proposed={action:"propose",id:task.id,videoUrl:"https://youtu.be/abcdefghijk"};
  await assert.rejects(run("backing_task",{...proposed,videoUrl:"https://example.org"}),/视频链接/);
  await run("backing_task",proposed);
  assert.equal(tasks.current("session")?.phase,"waiting");
  tasks=new BackingTasks(dir,studio);
  tools=connect();
  assert.equal(tasks.current("other"),undefined);
  assert.equal((await start()).task.id,task.id);
  assert.deepEqual(events,["library"]);
  assert.equal(tasks.current("session")?.candidate?.confirmed,false);
  await assert.rejects(run("backing_task",{action:"confirm",id:task.id,videoUrl:"https://youtu.be/zzzzzzzzzzz"}),/候选链接/);
  await assert.rejects(run("chart_create",{taskId:task.id}),/链接/);
  const confirmed=await run("backing_task",{...proposed,action:"confirm"});
  assert.deepEqual(confirmed.candidate,{access:"reference",url:"https://www.youtube.com/watch?v=abcdefghijk",confirmed:true});
  assert.equal(confirmed.phase,"waiting");
  await assert.rejects(run("backing_task",{action:"acquired",id:task.id,source:"test.mp4"}),/参考链接/);
  const item={id:task.id,url:"https://library.example.org/files/123",access:"library"};
  await run("backing_task",{...item,action:"propose"});
  await assert.rejects(run("backing_task",{...proposed,action:"confirm"}),/候选链接/);
  assert.throws(()=>tasks.requireDownload("session",task.id,item.url),/先确认/);
  assert.equal((await run("backing_task",{...item,action:"confirm"})).phase,"working");
  assert.equal(tasks.requireDownload("session",task.id,item.url).id,task.id);
  assert.throws(()=>tasks.downloaded("session",task.id,item.url+"4",source),/先确认/);
  await assert.rejects(run("chart_create",{taskId:task.id}),/可读文件/);
  await assert.rejects(run("backing_task",{action:"acquired",id:task.id,source:item.url}),/文件名/);
  assert.deepEqual(events,["library"]);
  const song=studio.add({path:source.replace("mp4","m4a")},"session");
  await studio.settled(song);
  tasks.downloaded("session",task.id,item.url,source);
  assert.equal(tasks.requireReady("session",task.id).acquired,source);
  await run("backing_task",{action:"acquired",id:task.id,source:song});
  assert.equal(tasks.requireReady("session",task.id).acquired,song);
  const update={action:"update",id:task.id,source:song,goal:"只做第 2 到 3 小节"};
  await run("backing_task",update);
  assert.equal(tasks.current("session")!.goal,update.goal);
  await run("score_to_chart",{taskId:task.id,song,title:"练习",from:2,to:3});
  assert.equal(tasks.current("session")!.phase,"review");
  const finish=()=>run("backing_task",{action:"finish",id:task.id});
  await assert.rejects(finish,/不匹配/);
  file="练习.musicxml";
  assert.equal((await finish()).phase,"done");
  assert.equal(tasks.current("session"),undefined);
  await assert.rejects(run("backing_task",update),/当前任务/);
});

test("内置音乐技能引用的工具在桌面曲库和谱面工具中均可找到", async t => {
  const { BackingTasks } = await import("../src/music/backing-task.js");
  const { musicDesk } = await import("../src/music/desk.js");
  const { Skills } = await import("../src/memory/skills.js");
  const { REPO } = await import("../src/shared/paths.js");
  const { studio, source } = setup(t, () => ({}));
  const sessionId = () => "s";
  const desk = musicDesk(new BackingTasks(join(dirname(source), "tasks"), studio));
  const { videoFetch } = await import("../src/music/video-fetch.js");
  const tools = [...desk.tools(sessionId), ...songTools({ studio, sessionId }), videoFetch(new BackingTasks(dirname(source),studio),sessionId,()=>dirname(source))];
  const names = new Set(tools.map(tool => tool.name));
  for (const skill of new Skills(join(REPO, "skills")).list()) {
    const references = /\b(?:(?:score|chart|practice|ireal|song|document)_\w+|backing_task|video_fetch|arrangement)\b/g;
    for (const [name] of skill.body.matchAll(references)) {
      assert.ok(names.has(name), skill.name + " 引用了未注册的 " + name);
    }
  }
});
