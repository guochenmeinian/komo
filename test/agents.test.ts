import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { Type } from "@earendil-works/pi-ai";
import { AgentsHost, type AgentsTurn } from "../src/mcp/agents/host.js";
import { defineTool } from "../src/tools/tool.js";

const turn: AgentsTurn = { sessionId: "s1", turnId: "t1", rootId: "t1", depth: 0, engine: "codex", mode: "auto" };
const note = defineTool({
  name: "note", description: "Save a note", risk: "write",
  parameters: Type.Object({ text: Type.String() }),
  run: ({ text }) => `saved: ${text}`,
});

function proxy(env: Record<string, string>, command: string, args: string[]) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const replies = new Map<number, (value: any) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => { const m = JSON.parse(line); replies.get(m.id)?.(m); });
  let id = 0;
  return {
    call(method: string, params: unknown = {}) {
      const n = ++id;
      return new Promise<any>((resolve) => { replies.set(n, resolve); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
    },
    close() { child.stdin.end(); },
  };
}

test("agents 服务经 stdio 代理给外部引擎：列工具、按权限调用、轮结束后 token 失效", { timeout: 10_000 }, async () => {
  const asked: unknown[] = [];
  const host = new AgentsHost({
    tools: () => [note],
    permit: async (_turn, tool, args) => { asked.push([tool.name, args]); return { allowed: (args as { text: string }).text !== "秘密", verdict: "approved", risk: "write" }; },
  });
  await host.ready;
  const mount = host.mint(turn);
  const mcp = proxy(mount.env, mount.command, mount.args);
  try {
    const init = await mcp.call("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    const list = await mcp.call("tools/list");
    assert.deepEqual(list.result.tools.map((t: any) => [t.name, t.annotations]), [["note", { destructiveHint: false }]]);
    const ok = await mcp.call("tools/call", { name: "note", arguments: { text: "发版清单" } });
    assert.deepEqual(ok.result, { content: [{ type: "text", text: "saved: 发版清单" }], isError: false });
    const denied = await mcp.call("tools/call", { name: "note", arguments: { text: "秘密" } });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /denied/);
    const invalid = await mcp.call("tools/call", { name: "note", arguments: {} });
    assert.equal(invalid.result.isError, true);
    assert.deepEqual(asked, [["note", { text: "发版清单" }], ["note", { text: "秘密" }]]);
    host.revoke(mount.token);
    const revoked = await mcp.call("tools/list");
    assert.match(revoked.error.message, /token is no longer valid/);
  } finally {
    mcp.close();
    host.close();
  }
});

test("预热时（还没有一轮在跑）能列工具，不能调用；换掉会话的 token 后都不行", async () => {
  const host = new AgentsHost({ tools: () => [note], idleTools: () => [note], permit: async () => ({ allowed: true, verdict: "not-needed", risk: "write" }) });
  await host.ready;
  const mount = host.lease(turn.sessionId);
  const post = (path: string, body = "{}") => fetch(mount.url + path, { method: "POST", body, headers: { authorization: `Bearer ${mount.token}` } });
  try {
    const listed = await post("/agents/tools/list");
    assert.equal(listed.status, 200); assert.equal((await listed.json() as any).tools[0].name, "note");
    assert.equal((await post("/agents/tools/call", JSON.stringify({ name: "note", arguments: { text: "x" } }))).status, 401);
    host.resetLease(turn.sessionId);
    assert.equal((await post("/agents/tools/list")).status, 401);
  } finally { host.close(); }
});

test("agents 服务只认 127.0.0.1 的 Host 和这一轮的 token", async () => {
  const host = new AgentsHost({ tools: () => [note], permit: async () => ({ allowed: true, verdict: "not-needed", risk: "write" }) });
  await host.ready;
  const mount = host.mint(turn);
  const port = new URL(mount.url).port;
  const post = (headers: Record<string, string>) => fetch(`${mount.url}/agents/tools/list`, { method: "POST", body: "{}", headers });
  try {
    assert.equal((await post({ authorization: `Bearer ${mount.token}` })).status, 200);
    assert.equal((await post({ authorization: `Bearer ${"0".repeat(64)}` })).status, 401);
    assert.equal((await post({})).status, 401);
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve) => {
      const req = request({ host: "127.0.0.1", port, path: "/agents/tools/list", method: "POST", headers: { host: `localhost:${port}`, authorization: `Bearer ${mount.token}` } },
        (res) => { res.resume(); resolve(res.statusCode!); });
      req.end("{}");
    });
    assert.equal(status, 403);
  } finally { host.close(); }
});

test("MCP 和 Pi 客户端传递页图，文字里没有图片字节", async()=>{
  const {agentsClient}=await import("../src/mcp/agents/client.js");
  const host=new AgentsHost({tools:()=>[defineTool({name:"document_read",risk:"read",description:"view",
    parameters:Type.Object({}),run:(_,ctx)=>{ctx.image?.("pngData");return "page 2";}})],
    permit:async()=>({allowed:true,verdict:"not-needed",risk:"read"})});
  await host.ready;
  const mount=host.mint(turn);
  const mcp=proxy(mount.env,mount.command,mount.args);
  try {
    const response=await mcp.call("tools/call",{name:"document_read",arguments:{}});
    assert.deepEqual(response.result.content,[{type:"text",text:"page 2"},{type:"image",mimeType:"image/png",data:"pngData"}]);
    const [tool]=await agentsClient(mount).tools();
    let data="";
    assert.equal(await tool.run({},{now:()=>new Date(),image:v=>{data=v;}}),"page 2");
    assert.equal(data,"pngData");
  } finally { mcp.close();host.revoke(mount.token);host.close(); }
});
