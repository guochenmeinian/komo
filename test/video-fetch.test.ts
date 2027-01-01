import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { saveVideo } from "../src/music/video-fetch.js";
import { importFile } from "../src/music/media.js";

function response(body:Buffer, type="video/mp4", size=body.length) {
  return Object.assign(Readable.from([body]),{headers:{"content-type":type,"content-length":String(size)}}) as unknown as IncomingMessage;
}
const signal=new AbortController().signal;
test("视频获取拒绝网页、空文件和超限响应，不留下半成品",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"komo-video-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  await assert.rejects(saveVideo(response(Buffer.from("<html>"),"text/html"),dir,signal),/没有返回视频/);
  await assert.rejects(saveVideo(response(Buffer.alloc(0)),dir,signal),/为空/);
  await assert.rejects(saveVideo(response(Buffer.alloc(0),"video/mp4",2**30),dir,signal),/512/);
  assert.deepEqual(readdirSync(dir),[]);
});

test("本地生成测试视频，流式保存后验证轨道，再经 Komo 导入",async t=>{
  if (["ffmpeg","ffprobe"].some(name=>spawnSync(name,["-version"]).status!==0)) return t.skip("缺少 FFmpeg");
  const dir=mkdtempSync(join(tmpdir(),"komo-video-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,"test.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=s=64x64:r=10","-f","lavfi","-i","anullsrc","-t","1","-c:v","libx264","-c:a","aac",path]);
  const data=readFileSync(path);
  const saved=await saveVideo(response(data),dir,signal);
  assert.equal(saved.duration,1);
  assert.equal(saved.video,"h264");
  assert.equal(saved.audio,"aac");
  assert.equal(saved.bytes,data.length);
  assert.deepEqual(readFileSync(saved.path),data);
  await importFile(saved.path,dir,signal);
  assert.deepEqual(readFileSync(join(dir,"video.mp4")),data);
});
