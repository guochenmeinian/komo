import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { App } from "../src/runtime/app.js";
import { Hindsight, memoryInput } from "../src/runtime/hindsight.js";
import { fakeEngine } from "./fake-engine.js";

test("Hindsight ignores quotes, files, commands and common credentials", () => {
  for (const text of ["/new", "「练习」笔记\n正文", "看下\n\n[komo selection]\n[]", "file\n\n[attached files]\n- file",
    "https://example.org", "my API_KEY=demo", "密码 demo", "x".repeat(2001)]) assert.equal(memoryInput(text), undefined);
  assert.throws(() => new Hindsight("http://example.org", "test"));
});

test("desktop uses SDK recall and submits only the user turn asynchronously", async t => {
  const calls: {path:string; body:string}[] = [];
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const part of req) body += part;
    const path = req.url!;
    calls.push({path,body});
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify(path.includes("recall") ? {results:[{text:"Prefers a count-in",type:"world"}]} : {success:true,async:true,operation_id:"test"}));
  });
  server.listen(0, "127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const hs = new Hindsight("http://127.0.0.1:" + address.port, "exercise");
  const dir = mkdtempSync(join(tmpdir(),"komo-hindsight-"));
  const engine = fakeEngine("pi", async () => "assistant-only");
  const app = new App({ root:dir, dataDir:dir, channel:"desktop", engines:{pi:engine}, hindsight:hs });
  t.after(() => { app.shutdown(); server.close(); rmSync(dir,{recursive:true,force:true}); });
  await app.turn("I use a metronome", "user", 1);
  assert.match(engine.inputs[0].context ?? "", /Prefers a count-in/);
  for (let i=0; i<100 && hs.status === "已连接"; i++) await new Promise(resolve => setTimeout(resolve,10));
  assert.equal(hs.status,"写入请求已受理");
  assert.equal(calls.length,2);
  assert.match(calls[1].path,/banks\/exercise\/memories/);
  const body = JSON.parse(calls[1].body);
  assert.equal(body.async,true);
  assert.equal(body.items[0].content,"I use a metronome");
  assert.doesNotMatch(calls[1].body,/assistant-only/);
  server.close();
  server.closeAllConnections();
  await app.turn("Start again", "user", 1);
  assert.equal(engine.inputs.length,2);
  assert.doesNotMatch(engine.inputs[1].context ?? "", /Prefers a count-in/);
});
