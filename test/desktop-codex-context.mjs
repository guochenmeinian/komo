// Opt-in live test. Uses the signed-in Codex account and synthetic material or public catalog metadata.
import { chartXml } from "../electron/renderer/chart-make.js";
import { app, ipcMain } from "electron";
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { randomInt } from "node:crypto";
import assert from "node:assert/strict";

const tmp=app.getPath("userData");
if(!app.commandLine.hasSwitch("user-data-dir") || !basename(tmp).startsWith("komo-test-")) throw Error("Use an isolated --user-data-dir");
const data=join(tmp,"data"), notes=join(data,"workspaces","notes"), books=join(data,"books");
Object.assign(process.env,{KOMO_DATA_DIR:data,KOMO_FS_ROOT:"",KOMO_ENGINE:"codex",KOMO_MEMORY_EXTRACT:"0",KOMO_HINDSIGHT:"0",
  KOMO_MCP_CONFIG:"",LANGFUSE_HOST:"",LANGFUSE_SECRET_KEY:""});
for(const dir of [notes,books,join(tmp,"songs")]) mkdirSync(dir,{recursive:true});
writeFileSync(join(notes,"Cadence.musicxml"),chartXml({title:"Cadence",key:"C",sections:[{name:"A",bars:["C","F","G","C"]}]}));
const tabTest=app.commandLine.hasSwitch("tab-practice");
if (tabTest) {
  const api=await import("@coderline/alphatab");
  const importer=new api.importer.AlphaTexImporter();
  importer.initFromString("0.1.4 1.1 2.1 3.1 | 0.2.1",new api.Settings());
  const score=importer.readScore();
  writeFileSync(join(notes,"松林习作726.gp"),new api.exporter.Gp7Exporter().export(score,new api.Settings()));
}
const bpm=randomInt(60,90), code=randomInt(1000,9999);
writeFileSync(join(notes,"切分练习.md"),"# 夜航练习\n节拍器起始速度 "+bpm+" BPM。");
// A one-page fixture with an unpredictable label absent from the search index.
const stream="BT /F1 32 Tf 40 230 Td (Study "+code+") Tj ET";
const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+stream.length+" >>\nstream\n"+stream+"\nendstream"];
let pdf="%PDF-1.4\n",xref="xref\n0 6\n0000000000 65535 f \n";
objects.forEach((body,i)=>{
  xref+=String(pdf.length).padStart(10,"0")+" 00000 n \n";
  pdf+=(i+1)+" 0 obj\n"+body+"\nendobj\n";
});
writeFileSync(join(books,"Study.pdf"),pdf+xref+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+pdf.length+"\n%%EOF\n");
writeFileSync(join(books,"Study.pdf.index.json"),JSON.stringify({pages:["Study"]}));

async function exercise(arrange, backing, catalog, tabTest) {
  const wait=async cb=>{
    for(let i=0;i<900;i++){if(cb())return;await new Promise(r=>setTimeout(r,100));}
    throw Error("Timeout "+cb);
  };
  const $=s=>document.querySelector(s);
  await wait(()=>$("#input") && !$("#input").disabled);
  const turns=[];
  let current;
  window.komo.connect(({event:e,song})=>{
    if(!current)return;
    if(song?.type==="desk") current.calls.push([song.action,song.args.action].filter(Boolean).join("."));
    if(e?.type==="text") current.reply=(e.replace?"":current.reply)+e.delta;
    if(e?.type==="turn_end") {current.stop=e.stop;current.usage=e.usage;current.error=e.error;}
  });
  async function ask(text) {
    current={calls:[],reply:""};
    const input=$("#input");
    input.value=text;
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await wait(()=>!$("#send").disabled);
    $("#send").click();
    await wait(()=>current.stop);
    turns.push(current);
    if(current.stop!=="done") throw Error("Codex "+current.stop+" "+String(current.error).slice(0,160));
  }
  if($("#folderToggle").getAttribute("aria-expanded")==="false") $("#folderToggle").click();
  await wait(()=>$("#folderTree .row"));
  if(tabTest) {
    await ask("我想练松林习作726的吉他六线谱，前两小节循环，调到 78 BPM。只用本地文件。");
    if($("#chartTab").hidden || $("#bandBpm").value!=="78" || $("#bandLoop").hidden ||
        document.querySelectorAll('.lead-bar[aria-pressed="true"]').length!==2) throw Error("TAB practice missing "+JSON.stringify(turns[0].calls));
    return turns;
  }
  if(catalog) {
    await ask("帮我做夜曲的和弦进行");
    if (!/不能|无法|不能够|不支持|不能从|没法/.test(current.reply) || !/文件|拖入|上传|音频|谱面/.test(current.reply)) throw Error("missing material requirement");
    await ask("可以啊");
    return turns;
  }
  if(backing) {
    await ask("帮我把我自己的练习《松林习作726》做成和弦伴奏。先查本地曲库，没有的话问我要材料，不联网。");
    await ask("这是我写的全部和弦，C 大调，4/4 拍，每个和弦一小节，C、F、G、C。保存成可播放的 MusicXML，速度 84，打开核对之后告诉我，不要播放。");
    return turns;
  }
  if(arrange) {
    const row=[...document.querySelectorAll("#folderTree .row")].find(r=>r.textContent.includes("Cadence"));
    row.click();
    await wait(()=>document.querySelector('.lead-bar[data-bar="2"]'));
    document.querySelector('.lead-bar[data-bar="2"]').click();
    await ask("按知识库夜航练习的笔记查出起始速度。把这个数字用作新编配版本名，在新版本中只把选中小节改为 Fmaj7，保留原版，切换预览并核对差异，不播放。");
    return turns;
  }
  [...document.querySelectorAll("#folderTree .row")].find(r=>r.textContent.includes("Study")).click();
  await wait(()=>$("#paper canvas"));
  await ask("一般乐理问题，C 大三和弦有几个音？只回答数字。");
  await ask("我知识库的夜航练习笔记写的起始速度是多少？请查笔记并给出来源。");
  await ask("请看当前打开的 PDF 原图，Study 后面的编号是什么？只回答编号。");
  return turns;
}
setTimeout(()=>app.exit(2),300000);
app.once("browser-window-created",(_,w)=>{
  w.webContents.setBackgroundThrottling(false);
  w.webContents.once("did-finish-load",async()=>{
    try {
      const arrange=app.commandLine.hasSwitch("arrange");
      const backing=app.commandLine.hasSwitch("backing");
      const catalog=app.commandLine.hasSwitch("catalog");
      if(backing || catalog) {
        ipcMain.removeHandler("komo:iRealLibrary");
        ipcMain.handle("komo:iRealLibrary",()=>[]);
      }
      const turns=await w.webContents.executeJavaScript("("+exercise.toString()+")("+arrange+","+backing+","+catalog+","+tabTest+")");
      console.log(turns.map(t=>({calls:t.calls,stop:t.stop,usage:t.usage})));
      if(tabTest) {
        for(const action of ["document.find_tab","document.open_tab","practice","score"]) assert.ok(turns[0].calls.includes(action),action);
        return app.exit(0);
      }
      if(catalog) {
        assert.deepEqual(turns.flatMap(t=>t.calls).filter(c=>c==="library"),["library"]);
        const dir=join(tmp,"backing-tasks");
        const task=JSON.parse(readFileSync(join(dir,readdirSync(dir)[0]),"utf8"));
        assert.equal(task.phase,"waiting");
        const sessions=join(data,"sessions");
        const messages=readdirSync(sessions).filter(n=>n.endsWith(".jsonl"))
          .flatMap(n=>readFileSync(join(sessions,n),"utf8").trim().split("\n"))
          .map(line=>JSON.parse(line).message);
        const calls=messages.filter(m=>m?.role==="assistant").flatMap(m=>m.content).filter(c=>c.type==="toolCall");
        const video=calls.findIndex(c=>c.name.endsWith("song_search") || c.arguments?.arguments?.name==="song_search");
        const wait=calls.findIndex(c=>c.arguments?.arguments?.action==="propose");
        assert.ok(task.video?.confirmed && turns[0].reply.includes(task.video.url.split("v=")[1]),"same video confirmed");
        assert.match(turns[0].reply,/[？?]/);
        assert.ok(calls.some(c=>c.arguments?.arguments?.action==="confirm"));
        assert.equal(calls.filter(c=>c.arguments?.arguments?.name==="song_search").length,1);
        assert.ok(video>=0 && video<wait,"YouTube lookup before waiting");
        const queries=messages.filter(m=>m?.toolName?.endsWith("web_search"));
        assert.match(JSON.stringify(queries),/songsterr\.com/i);
        assert.match(JSON.stringify(queries),/ultimate-guitar\.com/i);

        return app.exit(0);
      }
      if(backing) {
        assert.deepEqual(turns[0].calls.filter(c=>c==="library"),["library"]);
        assert.ok(!turns[1].calls.includes("library") && turns[1].calls.includes("create"));
        const taskDir=join(tmp,"backing-tasks");
        const [name]=readdirSync(taskDir);
        const task=JSON.parse(readFileSync(join(taskDir,name),"utf8"));
        assert.equal(task.phase,"done");
        assert.equal(task.artifact.bars,4);
        const xml=readFileSync(join(data,"workspaces","attachments",basename(name,".json"),task.artifact.file),"utf8");
        assert.equal(xml.match(/<measure /g)?.length,4);
        assert.match(xml,/tempo="84"/);
        return app.exit(0);
      }
      if(arrange) {
        for(const name of ["document.search_library","arrangement.fork","arrangement.patch","arrangement.preview","arrangement.diff"])
          assert.ok(turns[0].calls.includes(name),name+" missing");
        assert.ok(turns[0].reply.includes(String(bpm)) && turns[0].reply.includes("Fmaj7"));
        return app.exit(0);
      }
      const [general,note,view]=turns;
      assert.equal(general.calls.length,0);
      assert.ok(general.reply.includes("3"));
      assert.ok(note.calls.includes("document.search_library") && note.reply.includes(String(bpm)));
      assert.ok(view.calls.includes("document.view") && view.reply.includes(String(code)));
      app.exit(0);
    } catch(e) {console.error(e.message);app.exit(1);}
  });
});
await import("../electron/main.mjs");
