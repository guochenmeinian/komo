// Isolated renderer smoke test. No connection to a model or personal library.
import { app, BrowserWindow } from "electron";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

if (!app.commandLine.hasSwitch("user-data-dir") || !basename(app.getPath("userData")).startsWith("komo-test-")) throw Error("请使用独立的 komo-test- 临时目录");
setTimeout(()=>app.exit(2),20000);
app.whenReady().then(async()=>{
const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
win.webContents.session.webRequest.onBeforeRequest((details,cb)=>{
  if (details.url.endsWith("/renderer/alphaTab.mjs")) return cb({redirectURL:pathToFileURL(resolve("node_modules/@coderline/alphatab/dist/alphaTab.core.min.mjs")).href});
  cb({cancel:details.url.endsWith("/app.js")});
});
async function run() {
  window.komo={reading(){}};
  const {createReader}=await import("./reader.js");
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const e=document.createElement(tag); if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
  const source={title:"练习",chart:"[C   |F   |G   |C   Z",key:"C"};
  const reader=createReader({$,el,ask:async()=>source,changed(){}});
  const open=()=>reader.open({path:"ireal:test",name:"练习",page:1});
  await open();
  const assert=(ok,why)=>{if(!ok)throw Error(why);};
  // 测试页里谱面区是隐藏的，量不到宽度，查实际生效的样式：最小宽度会让 50% 看起来和 100% 一样
  const sheetStyle=()=>getComputedStyle(document.querySelector(".lead-sheet"));
  for(let i=0;i<3;i++) $("zoomOut").click();
  assert($("zoomLevel").textContent==="50%" && sheetStyle().width==="50%" && parseFloat(sheetStyle().minWidth)===0,"zoom out");
  $("zoomLevel").click();
  assert(sheetStyle().width==="100%","zoom reset");
  const act=(action,args={})=>reader.inspect("arrangement",{action,...args});
  assert(reader.context(true).chart?.revision && !reader.context(true).text,"whole chart sends metadata only");
  document.querySelector(".lead-bar").click();
  assert(reader.context(true).text.includes("C") && !reader.context(true).text.includes("BPM"),"selected bars only");
  assert(reader.context().range==="第 1 小节","single bar context");
  document.querySelector('.lead-bar[data-bar="3"]').dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}));
  assert(reader.context().range==="第 1–3 小节" && $("versions").hidden,"range context");
  $("bandLoop").click();
  const original=await act("list");
  const a=await act("fork",{revision:original.revision,name:"方案 A"});
  const version=a.created;
  const bars=[{bar:2,harmony:[{beat:1,name:"Fmaj7"}],grips:[{beat:1,frets:"xx3210"}]}];
  const patch=await act("patch",{revision:a.revision,version,bars});
  let blocked=false;
  try { await act("patch",{revision:a.revision,version,bars}); } catch {blocked=true;}
  assert(blocked,"stale patch");
  assert((await act("diff",{version})).changes.length===1,"diff");
  const read=async()=> (await reader.inspect("score",{from:2,to:2})).bars[0];
  assert((await read()).chords==="1:F","original");
  await act("preview",{version,revision:patch.revision});
  assert((await read()).chords==="1:Fmaj7" && (await read()).writtenGrips==="1:xx3210","preview");
  assert(!$("bandVersion").hidden && $("bandVersion").options.length===2,"menu");
  assert(document.querySelector(".lead-bar.arranged")?.dataset.bar==="2","changed bar");
  $("versionSwap").click();
  assert((await read()).chords==="1:F","A");
  $("versionSwap").click();
  assert((await read()).chords==="1:Fmaj7","B");
  $("arrangeApply").click();
  assert((await act("list")).preferred===version,"adopt");
  $("chartViews").querySelector('[value="tab"]').click();
  const toggle=document.querySelector(".tab-neck .fb-tools button");
  assert(toggle.getAttribute("aria-pressed")==="false" && $("chartNeck").querySelectorAll(".on").length>55,"scale");
  toggle.click();
  assert($("chartNeck").querySelector(".on.far") && $("chartNeck").querySelector(".sounding"),"overlay and grip");
  const [rootPick,scalePick]=document.querySelectorAll(".tab-neck .fb-scale select");
  scalePick.value="majorPenta"; scalePick.onchange();
  assert(JSON.parse(localStorage.getItem("komo.fretboard.v1")).scale==="majorPenta","scale saved");
  scalePick.value="auto"; rootPick.value="chord"; rootPick.onchange();
  assert(rootPick.selectedOptions[0].text.startsWith("C") && scalePick.selectedOptions[0].text.startsWith("大调"),"scale follows chord");
  rootPick.value="key"; rootPick.onchange();
  $("chartNow").querySelectorAll("button")[1].click();
  assert($("chartNow").children[1].classList.contains("on"),"audition marker");
  assert(toggle.title.includes("Fmaj7") && $("chartNeck").querySelectorAll(".sounding").length===4,"preview grip");
  toggle.click();
  assert(!$("chartNeck").querySelector(".on.far"),"scale restored");
  await open();
  assert((await read()).chords==="1:Fmaj7","reopen");
  await act("revert",{revision:(await act("list")).revision});
  assert((await read()).chords==="1:F","revert");
  const instrument=id=>$("instrument-"+id);
  $("bandInstruments").click();
  assert($("instrumentMenu").matches(":popover-open"),"instrument popover");
  const choose=await reader.inspect("practice",{style:"swing",instruments:{comp:"nylon",layer:"pad",bass:"electric",drums:"brush"}});
  assert(choose.instruments.comp==="nylon" && instrument("drums").value==="brush","agent instruments");
  const slider=$("instrumentRows").querySelector("input");
  slider.value="69"; slider.oninput(); slider.onchange();
  instrument("comp").value="piano"; instrument("comp").onchange();
  await reader.inspect("practice",{style:"rock"});
  await open();
  assert(instrument("comp").value==="piano" && instrument("layer").value==="pad" && slider.value==="69","saved mix");
  $("resetInstruments").click();
  assert(instrument("layer").value==="off" && instrument("comp").value==="auto" && slider.value==="100" && $("bandStyle").value==="rock","reset mix only");
  const api=await import("./alphaTab.mjs");
  const importer=new api.importer.AlphaTexImporter();
  importer.initFromString("0.1.4 1.1 2.1 3.1 | 0.2.1",new api.Settings());
  const score=importer.readScore();
  const bytes=new api.exporter.Gp7Exporter().export(score,new api.Settings());
  const tab=createReader({$,el,ask:async()=>bytes,changed(){}});
  await tab.open({path:"scale.gp",name:"scale.gp",page:1});
  assert(document.querySelectorAll(".lead-bar").length===2,$("paper").innerText || "missing bars");
  const meta=await tab.inspect("score",{detail:"overview"});
  assert(meta.kind==="tab" && meta.totalBars===2 && meta.bpm===120,"TAB overview");
  const first=(await tab.inspect("score",{from:1,to:1,detail:"full"})).bars[0];
  assert(first.notes.map(n=>n.fret).join()==="0,1,2,3" && first.notes.every(n=>n.string===1),"original frets");
  assert(!$("chartTab").hidden && $("chartNotes").querySelector("[data-note]"),"native TAB");
  $("chartViews").querySelector('[value="chart"]').click();
  assert($("chartTab").hidden && !$("paper").hidden,"iReal view");
  await tab.inspect("practice",{from:1,to:2,bpm:80,track:1});
  assert($("bandBpm").value==="80" && !$("bandLoop").hidden,"native loop");
  $("chartViews").querySelector('[value="tab"]').click();
  assert(!$("chartTab").hidden && $("chartNotes").querySelector("[data-note]"),"back to TAB");
  await tab.open(null);
  const xml=new TextEncoder().encode('<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines><staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>2</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>2</tuning-octave></staff-tuning><staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes><harmony><root><root-step>C</root-step></root><kind>major</kind></harmony><note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>whole</type><notations><technical><string>1</string><fret>0</fret></technical></notations></note></measure></part></score-partwise>');
  const mixed=createReader({$,el,ask:async()=>xml,changed(){}});
  await mixed.open({path:"mixed.musicxml",name:"mixed.musicxml",page:1});
  assert($("paper").querySelector(".lead-bar"),$("paper").innerText+" missing mixed chart");
  const bar=(await mixed.inspect("score",{from:1,to:1,detail:"full"})).bars[0];
  assert(bar.chords==="1:C" && bar.notes.length===1 && bar.notes[0].string===1 && bar.notes[0].fret===0,"XML harmony + tab "+JSON.stringify(bar));
  await mixed.open(null);

  const {chartXml,readBack}=await import("./chart-make.js");
  const study={title:"双视图练习",key:"F",bpm:92,sections:[{name:"A",bars:["1:F 2.5:C","-","T6/8 Bb"]}],tab:[
    {bar:1,beat:1,string:6,fret:1,length:4},
    {bar:1,beat:1,string:2,fret:1,length:1},
    {bar:1,beat:1,string:1,fret:1,length:1},
    {bar:1,beat:2.5,string:1,fret:0,length:0.5},
    {bar:3,beat:2,string:5,fret:1,length:1}
  ]};
  let encoded=chartXml(study);
  const verified=await readBack(encoded);
  assert(verified.tabNotes===5 && verified.totalBars===3,"generated score");
  const generated=createReader({$,el,ask:async()=>new TextEncoder().encode(encoded),changed(){}});
  await generated.open({path:"generated.musicxml",name:study.title,page:1});
  const rows=(await generated.inspect("score",{from:1,to:3,detail:"full"})).bars;
  assert(rows[0].chords==="1:F 2.5:C" && rows[1].notes.length===0 && rows[2].beats===2,JSON.stringify(rows));
  assert(!$("chartTab").hidden && $("chartNotes").querySelectorAll("[data-note]").length>=5,"generated TAB");
  $("chartViews").querySelector('[value="chart"]').click();
  assert(!$("paper").hidden && $("paper").querySelectorAll(".lead-bar").length===3,"generated chart");
  $("chartViews").querySelector('[value="tab"]').click();
  assert(!$("chartTab").hidden && $("bandBpm").value==="92","generated TAB tempo");
  const rendered=(await generated.inspect("score",{detail:"overview"})).render;
  assert(rendered.chartBars===3 && rendered.view==="tab" && rendered.tabLines>0 && rendered.renderedNotes>=5,JSON.stringify(rendered));
  await generated.open(null);
  const {revise}=await import("./chart-make.js");
  const added=revise(study,{append:true,sections:[{name:"B",bars:["F"]}],tab:[{bar:4,beat:1,length:1,string:1,fret:1}]});
  encoded=chartXml(added);
  await generated.open({path:"generated.musicxml",name:study.title,page:1});
  const last=(await generated.inspect("score",{from:4,to:4,detail:"full"})).bars[0];
  assert(last.notes.length===1 && last.notes[0].fret===1,"reopen after append "+JSON.stringify(last));
  await generated.open(null);
  const single={...study,sections:[{name:"B",bars:["-"]}],tab:study.tab.slice(0,1)};
  assert((await readBack(chartXml(single))).chart.key==="F","TAB only");
  console.log("生成双视图与纯 TAB 校验通过");
  return "编程制谱、双视图渲染、续写重开、乐器切换、叠加、音量、重开、恢复默认、原谱导入、指法、双视图、选段、循环、编配创建、冲突保护、对比、预览、采用、重开、恢复原版通过";
}
try {
  await win.loadFile(fileURLToPath(new URL("../electron/renderer/index.html",import.meta.url)));
  console.log(await win.webContents.executeJavaScript("("+run.toString()+")()"));
  app.exit(0);
} catch(e) {console.error(e);app.exit(1);}
});
