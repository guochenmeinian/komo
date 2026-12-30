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
  const act=(action,args={})=>reader.inspect("arrangement",{action,...args});
  const assert=(ok,why)=>{if(!ok)throw Error(why);};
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
  const preview=await act("preview",{version,revision:patch.revision});
  assert((await read()).chords==="1:Fmaj7" && (await read()).writtenGrips==="1:xx3210","preview");
  assert(!$("bandVersion").hidden && $("bandVersion").options.length===2,"menu");
  await act("apply",{revision:preview.revision,version});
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
