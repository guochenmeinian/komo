import assert from "node:assert/strict";
import { after, test } from "node:test";
import { findTools, listedTools, unwrapCall } from "../src/mcp/agents/bridge.js";
import { Type } from "@earendil-works/pi-ai";
test("工具桥：MCP 工具太大时只列 find_tool / use_tool，按词找到，use_tool 拆成真正的工具", () => {
  const big = (name: string, description: string) => ({ name, description: description + " x".repeat(6000), source: "mcp:notion", parameters: Type.Object({}), run: () => name });
  const tools = [{ name: "example_tool", description: "m", parameters: Type.Object({}), run: () => "" }, big("notion__create-pages", "Create pages"), big("notion__search", "Search the workspace")];
  assert.deepEqual(listedTools(tools).map((t) => t.name), ["example_tool", "find_tool", "use_tool"]);
  assert.deepEqual(listedTools(tools.slice(0, 1)).map((t) => t.name), ["example_tool"]);
  assert.equal(JSON.parse(findTools(tools.slice(1), "create a page")).matches[0].name, "notion__create-pages");
  const own = JSON.parse(findTools(tools.slice(1), "example_tool other_tool", tools.slice(0, 1)));
  assert.deepEqual([own.matches.map((m: { name: string }) => m.name), /directly/.test(own.next)], [["example_tool"], true]);
  assert.deepEqual(unwrapCall("use_tool", { name: "notion__search", arguments: { q: 1 } }), { name: "notion__search", args: { q: 1 } });
  assert.throws(() => unwrapCall("use_tool", {}), /needs/);
});

test("长工具说明不会让工具桥返回被截断的 JSON", () => {
  const tools = Array.from({length:5},(_,i)=>({name:"notes_"+i,description:"note ".repeat(4500),parameters:Type.Object({}),run:()=>""}));
  const text=findTools(tools,"note");
  assert.ok(text.length <= 16000);
  assert.equal(JSON.parse(text).matches.length,5);
});

test("低频原生工具按分类、中文词和精确名称检索，普通工具直接列出", async () => {
  const tools = ["score_read","song_search","chart_create","trigger","memory"].map(name=>({name,description:name,parameters:Type.Object({}),run:()=>""}));
  const listed=listedTools(tools);
  assert.deepEqual(listed.map(t=>t.name),["score_read","memory","find_tool","use_tool"]);
  const find=listed.find(t=>t.name==="find_tool")!;
  assert.match(find.description,/自动化/);
  for (const [query,expected] of [["找歌","song_search"],["和弦伴奏","chart_create"],["trigger","trigger"]]) {
    const r=JSON.parse(await find.run({query},{now:()=>new Date()}));
    assert.equal(r.matches[0].name,expected);
    assert.match(r.next,/use_tool/);
  }
});
