import assert from "node:assert/strict";
import { test } from "node:test";
import { searchCharts } from "../src/music/chart-search.js";

test("iReal 只跟随站内搜索跳转，帖子标题去掉高亮",async()=>{
  const r=await searchCharts("Autumn Leaves",undefined,async url=>
    String(url).includes("/search/search") ? Response.redirect("https://forums.irealpro.com/search/123/") :
      new Response('<a href="/threads/autumn.12/"><em>Autumn</em> Leaves</a>'));
  assert.deepEqual(r.matches,[{title:"Autumn Leaves",url:"https://forums.irealpro.com/threads/autumn.12/"}]);
  let calls=0;
  const bad=await searchCharts("Song",undefined,async()=>{calls++;return Response.redirect("https://example.org/search/123/")});
  assert.equal(calls,1);
  assert.equal(bad.status,"unavailable");
});

test("无结果、网页变化和取消分别处理",async()=>{
  assert.equal((await searchCharts("Song",undefined,async()=>new Response("No results found"))).status,"empty");
  assert.equal((await searchCharts("Song",undefined,async()=>new Response("blocked"))).status,"unavailable");
  await assert.rejects(searchCharts("Song",AbortSignal.abort(),async()=>{throw Error()}),/abort/i);
});

test("临时故障只重试一次，限流和未命中不重试",async()=>{
  for (const status of [503,429,403,200]) {
    let calls=0;
    const result=await searchCharts("Song",undefined,async()=>{
      calls++;
      return new Response("No results found",{status});
    });
    assert.equal(calls,status===503?2:1);
    assert.equal(result.status,status===200?"empty":"unavailable");
  }
});

test("断线后恢复可继续，取消立即结束",async()=>{
  let calls=0;
  const result=await searchCharts("Song",undefined,async()=>{
    if (++calls===1) throw new TypeError("fetch failed");
    return new Response("No results found");
  });
  assert.equal(result.status,"empty");
  assert.equal(calls,2);
  const stop=new AbortController();
  await assert.rejects(searchCharts("Song",stop.signal,async()=>{
    stop.abort();
    throw new TypeError("fetch failed");
  }),/abort/i);
});
