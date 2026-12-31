// Isolated renderer smoke test. No connection to a model or personal library.
import { app, BrowserWindow } from "electron";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

if (!app.commandLine.hasSwitch("user-data-dir") || !basename(app.getPath("userData")).startsWith("komo-test-")) throw Error("请使用独立的 komo-test- 临时目录");
setTimeout(()=>app.exit(2),20000);
app.whenReady().then(async()=>{
const win=new BrowserWindow({show:false,webPreferences:{backgroundThrottling:false}});
win.webContents.session.webRequest.onBeforeRequest((details,cb)=>cb({cancel:details.url.endsWith("/app.js")}));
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
  return "编配创建、冲突保护、对比、预览、采用、重开、恢复原版通过";
}
try {
  await win.loadFile(fileURLToPath(new URL("../electron/renderer/index.html",import.meta.url)));
  console.log(await win.webContents.executeJavaScript("("+run.toString()+")()"));
  app.exit(0);
} catch(e) {console.error(e);app.exit(1);}
});
