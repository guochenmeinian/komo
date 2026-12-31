import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Knowledge } from "../src/surfaces/desktop/knowledge.js";
import { TextIndex } from "../src/surfaces/desktop/text-index.js";

test("知识库按标题和页码检索，重启复用索引，更新和删除不会留下旧片段", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"komo-search-"));
  const root=join(dir,"notes"), path=join(dir,"教材.pdf"), note=join(root,"练习.md");
  mkdirSync(root);
  writeFileSync(path,"fixture");
  writeFileSync(note,"# 跟拍\n节拍器只响二四拍\n## 和弦替代\n试试在慢速伴奏里连接声部");
  writeFileSync(path+".index.json",JSON.stringify({
    pages:["封面","长句".repeat(500)+"换把"],topics:{2:"和弦替代"},printedOffset:1
  }));
  const create=()=>new Knowledge(dir,root,()=>[{name:"教材.pdf",path}]);
  let index=create();
  t.after(()=>{index.close();rmSync(dir,{recursive:true,force:true});});
  const result=await index.search("和弦替代");
  assert.deepEqual(new Set(result.results.map(r=>r.source)),new Set(["教材.pdf","练习.md"]));
  assert.equal(result.results.find(r=>r.page===2)?.printed,3);
  assert.equal((await index.search("换把")).results[0].page,2);
  assert.equal(index.indexedBook("教材.pdf")?.pages[1].length,1002);
  assert.equal((await index.search("节拍器")).results[0].topic,"跟拍");
  index.close();
  index=create();
  writeFileSync(note,"# Swing\n三连音");
  assert.equal((await index.search("节拍器")).results.length,0);
  assert.equal((await index.search("三连音")).results[0].topic,"Swing");
  assert.equal(index.indexedBook("教材.pdf")?.topics?.[2],"和弦替代");
  rmSync(path);
  assert.equal((await index.search("换把")).results.length,0);
  await assert.rejects(index.search(" "),/检索词/);
});

test("按原页返回，长页只摘录命中附近的正文，空白页不改变页码", t=>{
  const dir=mkdtempSync(join(tmpdir(),"komo-pages-"));
  const index=new TextIndex(dir,dir);
  t.after(()=>{index.close();rmSync(dir,{recursive:true,force:true});});
  const pages=["封面","","左手换把  ".repeat(400)+"C♯m7   voicing\n声部连接"];
  index.save("练习.pdf","1",{pages,printedOffset:-1,ocr:false});
  assert.deepEqual(index.book("练习.pdf")?.pages,pages);
  assert.equal(index.book("练习.pdf")?.ocr,false);
  const hit=index.search("C#m7",0).results;
  assert.equal(hit.length,1);
  assert.equal(hit[0].page,3);
  assert.equal(hit[0].printed,2);
  assert.match(hit[0].excerpt,/C♯m7 voicing/);
  assert.ok(hit[0].excerpt.length<=602);
  assert.equal(index.search("换把",0).results.length,1);
  assert.equal(index.search("Cm7",0).results.length,0);
});

test("相同标题跨页检索稳定翻页，能取到第 100 条之后的结果",t=>{
  const dir=mkdtempSync(join(tmpdir(),"komo-pagination-"));
  const index=new TextIndex(dir,dir);
  t.after(()=>{index.close();rmSync(dir,{recursive:true,force:true});});
  index.save("教材.pdf","1",{pages:Array(105).fill("Swing time")});
  const hits=[];
  for(let offset:number|null=0;offset!==null;) {
    const result=index.search("Swing",offset);
    hits.push(...result.results.map(r=>r.page));
    offset=result.next_offset;
  }
  assert.deepEqual(hits,Array.from({length:105},(_,i)=>i+1));
});

test("知识库缓存从旧表重建，保留笔记原文",async t=>{
  const {DatabaseSync}=await import("node:sqlite");
  const {createHash}=await import("node:crypto");
  const dir=mkdtempSync(join(tmpdir(),"komo-upgrade-"));
  const file=join(dir,"新笔记.md");
  writeFileSync(file,"# 切分音\n夜航练习");
  const key=createHash("sha256").update(dir).digest("hex");
  for(const suffix of [".sqlite","-plain.sqlite"]) {
    const db=new DatabaseSync(join(dir,key+suffix));
    db.exec("CREATE TABLE chunks(id INTEGER, vector BLOB); CREATE TABLE files(source TEXT);");
    db.close();
  }
  const index=new Knowledge(dir,dir,()=>[]);
  t.after(()=>{index.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal((await index.search("夜航练习")).results[0].topic,"切分音");
  const {readFileSync}=await import("node:fs");
  assert.equal(readFileSync(file,"utf8"),"# 切分音\n夜航练习");
});

// Stand-ins for Poppler and Tesseract. Page 2 always fails; page 1 already has text.
function fakeTools(t: import("node:test").TestContext) {
  const dir=mkdtempSync(join(tmpdir(),"komo-ocr-"));
  const bin=join(dir,"bin"), root=join(dir,"notes"), log=join(dir,"ocr.log");
  mkdirSync(bin); mkdirSync(root);
  const tool=(name:string,body:string)=>{writeFileSync(join(bin,name),"#!/bin/sh\n"+body);chmodSync(join(bin,name),0o755);};
  tool("pdftotext","printf 'Intro\\f\\f\\f'\n");
  tool("pdftoppm",'[ "$1" = "-v" ] && exit 0\n[ "$2" = "2" ] && exit 1\nfor out; do :; done\necho page > "$out.png"\n');
  const installTesseract=(langs="eng")=>tool("tesseract",
    `[ "$1" = "--list-langs" ] && { echo "${langs}"; exit 0; }\necho x >> "${log}"\necho Syncopation\n`);
  const path=process.env.PATH, lang=process.env.KOMO_OCR_LANG;
  process.env.PATH=bin+":/bin"; delete process.env.KOMO_OCR_LANG;
  writeFileSync(join(root,"scan.pdf"),"fixture");
  writeFileSync(log,"");
  let index=new Knowledge(dir,root,()=>[]);
  t.after(()=>{
    index.close(); process.env.PATH=path;
    if(lang===undefined) delete process.env.KOMO_OCR_LANG; else process.env.KOMO_OCR_LANG=lang;
    rmSync(dir,{recursive:true,force:true});
  });
  return {
    dir, root, installTesseract,
    ocrRuns:()=>readFileSync(log,"utf8").split("\n").length-1,
    restart:()=>{index.close();index=new Knowledge(dir,root,()=>[]);},
    settled:async(query:string)=>{
      for(let i=0;i<40;i++){const r=await index.search(query);if(!r.pending)return r;}
      throw Error("indexing did not finish");
    },
  };
}

test("扫描件一页识别失败不影响后面的页，坏页不会反复重试",async t=>{
  const k=fakeTools(t);
  k.installTesseract();
  const found=await k.settled("Syncopation");
  assert.deepEqual(found.results.map(r=>r.page),[3]);
  assert.match(found.warnings.join(),/scan\.pdf 有 1 页识别失败（第 2 页）/);
  k.restart();
  await k.settled("Syncopation");
  assert.equal(k.ocrRuns(),1);
});

test("缺少 OCR 工具或语言包时保留已有文字，装好后自动补识别",async t=>{
  const k=fakeTools(t);
  const before=await k.settled("Intro");
  assert.deepEqual(before.results.map(r=>r.page),[1]);
  assert.match(before.warnings.join(),/尚未识别/);
  k.installTesseract("osd");
  assert.equal((await k.settled("Syncopation")).results.length,0);
  assert.equal(k.ocrRuns(),0);
  k.installTesseract();
  const after=await k.settled("Syncopation");
  assert.deepEqual(after.results.map(r=>r.page),[3]);
  assert.doesNotMatch(after.warnings.join(),/尚未识别/);
  assert.equal((await k.settled("Intro")).results.length,1);
});

test("旧版索引里没识别完的书升级后重跑一次",async t=>{
  const k=fakeTools(t);
  k.installTesseract();
  await k.settled("Intro");
  const {DatabaseSync}=await import("node:sqlite");
  const {readdirSync}=await import("node:fs");
  const db=new DatabaseSync(join(k.dir,readdirSync(k.dir).find(f=>f.endsWith(".sqlite"))!));
  db.exec("PRAGMA user_version=1");
  db.close();
  for(let i=0;i<2;i++){k.restart();await k.settled("Syncopation");}
  assert.equal(k.ocrRuns(),2);
});
