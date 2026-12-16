import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askEngine } from "../src/engines/ask.js";
import { Brief, fillDates, recordsOf, type BriefItem, type BriefOptions } from "../src/runtime/brief.js";
import type { ToolDef } from "../src/tools/tool.js";
import { fakeEngine } from "./fake-engine.js";

const at = (hh: number, mm = 0, day = 17) => new Date(2026, 11, day, hh, mm);
const mail = (rows: () => unknown, risk: "read" | "write" = "read"): ToolDef =>
  ({ name: "gmail__search", description: "", parameters: {}, risk, run: () => JSON.stringify(rows()) });

function setup(o: Partial<BriefOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "komo-brief-"));
  const asked: string[] = [], news: BriefItem[][] = [];
  let reply = '{"quiet":true}';
  const options: BriefOptions = {
    file: join(dir, "brief.json"), tools: () => [], resolvePath: (p) => join(dir, p), about: () => "- 用户叫阿明", onChange: () => {}, onNews: (i) => news.push(i),
    ask: async (_, text) => { asked.push(text); return reply; }, ...o,
  };
  return { dir, asked, news, options, brief: new Brief(options), say: (r: unknown) => { reply = typeof r === "string" ? r : JSON.stringify(r); } };
}

test("拆记录：JSON 按编号认，改过的算新的；空结果不是一条记录；文本按行", () => {
  const a = recordsOf('{"data":{"messages":[{"id":"m1","subject":"报价"},{"id":"m2","html_url":"https://x.com/2"}]}}');
  assert.equal(a.length, 2);
  assert.equal(a[1].link, "https://x.com/2");
  assert.deepEqual(recordsOf('{"messages":[],"total":0}'), []);
  assert.deepEqual(recordsOf("[]"), []);
  const key = (s: string) => recordsOf(s)[0].key;
  assert.equal(key('[{"id":1,"updated_at":"a","x":1}]'), key('[{"id":1,"updated_at":"a","x":2}]'));
  assert.notEqual(key('[{"id":1,"updated_at":"a"}]'), key('[{"id":1,"updated_at":"b"}]'));
  assert.deepEqual(recordsOf("# 今天\n---\n- [ ] 交周报\n- [ ] 交周报\n").map((r) => r.text), ["# 今天", "- [ ] 交周报"]);
});

test("固定参数里的日期占位按当天展开", () => {
  assert.deepEqual(fillDates({ a: "{today}T00:00:00", b: ["{tomorrow}"], n: 3 }, at(9, 0, 31)), { a: "2026-12-31T00:00:00", b: ["2027-01-01"], n: 3 });
});

test("没到点不检查；没有新记录不叫模型；新的只送新的", async () => {
  const rows = [{ id: "m1", subject: "报价" }];
  const t = setup({ tools: () => [mail(() => rows)] });
  t.brief.configure({ time: "08:00" });
  await t.brief.addSource({ label: "邮件", tool: "gmail__search" });
  await t.brief.tick(at(7, 59));
  assert.equal(t.asked.length, 0);
  await t.brief.tick(at(8));
  assert.equal(t.asked.length, 1);
  await t.brief.tick(at(8, 30));
  await t.brief.tick(at(9, 1));
  assert.equal(t.asked.length, 1, "一小时后检查过，但没有新记录");
  rows.push({ id: "m2", subject: "开会" });
  t.say({ items: [{ record: "r1", title: "下午开会", why: "需要你确认时间" }] });
  await t.brief.tick(at(10, 2));
  assert.equal(t.asked.length, 2);
  assert.doesNotMatch(t.asked[1], /报价/);
  assert.deepEqual(t.brief.view(at(10, 3)).items.map((i) => [i.title, i.source]), [["下午开会", "邮件"]]);
  assert.equal(t.news.length, 1);
});

test("模型编的记录和链接不要；链接只从记录里取", async () => {
  const t = setup({ tools: () => [mail(() => [{ id: "m1", url: "https://real.example/1" }])] });
  await t.brief.addSource({ label: "邮件", tool: "gmail__search" });
  t.say({ items: [{ record: "r9", title: "不存在" }, { record: "r1", title: "真的", why: "看一下", link: "https://evil.example" }, { record: "r1", title: "重复" }] });
  await t.brief.tick(at(9));
  assert.deepEqual(t.brief.view(at(9)).items.map((i) => [i.title, i.link]), [["真的", "https://real.example/1"]]);
});

test("回答不合格式：说明没整理成，记录留着下次再送", async () => {
  const t = setup({ tools: () => [mail(() => [{ id: "m1", subject: "报价" }])] });
  await t.brief.addSource({ label: "邮件", tool: "gmail__search" });
  t.say("我看完了，没什么事");
  await t.brief.tick(at(9));
  assert.equal(t.brief.view(at(9)).troubles[0].label, "整理");
  t.say({ items: [{ record: "r1", title: "报价", why: "等你回" }] });
  await t.brief.tick(at(9, 11));
  const v = t.brief.view(at(9, 11));
  assert.deepEqual([v.items.length, v.troubles.length], [1, 0]);
});

test("读失败写成读失败，别的来源照常；会改东西的工具不能当来源", async () => {
  let broken = false;
  const t = setup({ tools: () => [mail(() => { if (broken) throw new Error("401 登录过期"); return [{ id: "m1" }]; })] });
  writeFileSync(join(t.dir, "todo.md"), "- [ ] 交周报");
  await t.brief.addSource({ label: "邮件", tool: "gmail__search" });
  await t.brief.addSource({ label: "待办", path: "todo.md" });
  broken = true;
  t.say({ items: [{ record: "r1", title: "交周报", why: "今天截止" }] });
  await t.brief.tick(at(9));
  const v = t.brief.view(at(9));
  assert.deepEqual(v.troubles, [{ label: "邮件", error: "401 登录过期" }]);
  assert.equal(v.items[0].source, "待办");
  const w = setup({ tools: () => [mail(() => [], "write")] });
  await assert.rejects(w.brief.addSource({ label: "邮件", tool: "gmail__search" }), /只读/);
  await assert.rejects(w.brief.addSource({ label: "没有", path: "none.md" }));
  assert.equal(w.brief.view().sources.length, 0);
});

test("处理过的第二天不再出现，没处理的会；重启后还在", async () => {
  const t = setup();
  writeFileSync(join(t.dir, "todo.md"), "- [ ] 交周报\n- [ ] 订票");
  await t.brief.addSource({ label: "待办", path: "todo.md" });
  t.say({ items: [{ record: "r1", title: "交周报" }, { record: "r2", title: "订票" }] });
  await t.brief.tick(at(9));
  t.brief.close(t.brief.view(at(9)).items[0].id);
  const again = new Brief(t.options);
  assert.deepEqual(again.view(at(9)).items.map((i) => i.title), ["订票"]);
  assert.deepEqual(again.view(at(7, 0, 18)).items, [], "昨天的卡片不显示");
  t.say({ items: [{ record: "r1", title: "订票" }] });
  await again.tick(at(9, 0, 18));
  assert.doesNotMatch(t.asked.at(-1)!, /交周报/);
  assert.equal(again.view(at(9, 0, 18)).items.length, 1);
});

test("一天最多叫 8 次模型", async () => {
  let n = 0;
  const t = setup({ tools: () => [mail(() => [{ id: ++n }])] });
  await t.brief.addSource({ label: "邮件", tool: "gmail__search" });
  for (let h = 8; h < 24; h++) await t.brief.tick(at(h, 1));
  assert.equal(t.asked.length, 8);
});

test("后台问一句：不带工具，要权限一律拒绝，失败会报出来", async () => {
  let verdict = "";
  const ok = fakeEngine("codex", async (_, turn) => { verdict = await turn.ask("q", { tool: "bash", input: {}, risk: "destructive" }); return "好"; });
  assert.equal(await askEngine(ok, { system: "s", text: "t", cwd: "/" }), "好");
  assert.equal(verdict, "deny");
  assert.deepEqual([ok.inputs[0].textOnly, ok.inputs[0].agents], [true, undefined]);
  const busy = fakeEngine("codex", async (_, turn) => { turn.emit({ type: "item.started", itemType: "tool", itemId: "t", title: "node_repl__js", input: {} }); return "好"; });
  await assert.rejects(askEngine(busy, { system: "s", text: "t", cwd: "/" }), /不该用工具/);
  const bad = fakeEngine("codex", async () => { throw new Error("额度用完"); });
  await assert.rejects(askEngine(bad, { system: "s", text: "t", cwd: "/" }), /额度用完/);
});
