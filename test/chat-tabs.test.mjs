import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatTabs } from "../electron/renderer/chat-tabs.js";
import { createTabStrip } from "../electron/renderer/tab-strip.js";

function setup(options = {}) {
  const el = () => ({
    children: [], dataset:{}, style:{}, classList:{toggle(){}}, scrollIntoView(){}, getBoundingClientRect:() => ({left:0}),
    setAttribute(key,value) { this[key] = String(value); },
    append(...nodes) { for (const n of nodes) { this.children.push(n); n.parent = this; } },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  });
  const host = el(), calls = [], errors = [];
  const strip = createTabStrip({ $:() => host, el, icon:el });
  let doc;
  const tabs = createChatTabs({ strip, icon:el, home:() => { calls.push("home"); look(); }, onError:e => errors.push(e), ...options,
    async switchTo(id) {
      if (id === "missing") throw Error("会话已移除");
      calls.push(id);
      visit(id || "new");
    }
  });
  /** 看一份资料；不给就是单独看对话 */
  function look(key) {
    doc = key;
    if (key) strip.put("doc:" + key, { name:key, mark:el, run:() => look(key), close(){} });
    tabs.view(key && "doc:" + key);
  }
  function visit(id, list = []) { tabs.update(id, list); look(); }
  const shown = () => strip.order();
  const current = () => host.children.filter(n => n.children[0]["aria-current"] === "true").map(n => n.dataset.tab);
  const label = key => host.children.find(n => n.dataset.tab === key).children[0].title;
  return { tabs, strip, look, visit, shown, current, label, calls, errors };
}

test("一段对话只占一个标签，离开最近列表仍保留，改名同步", () => {
  const { visit, shown, current, label } = setup();
  visit("a", [{id:"a",title:"练习"}]);
  visit("b");
  visit("a", [{id:"a",title:"新标题"}]);
  assert.deepEqual(shown(), ["chat:a","chat:b"]);
  assert.deepEqual(current(), ["chat:a"]);
  assert.equal(label("chat:a"), "新标题");
});
test("看资料时空白对话不占标签，发了消息才在最右边多出一个，旁边的资料仍是当前标签", () => {
  const talked = new Set();
  const { tabs, look, shown, current, visit } = setup({ unused:id => !talked.has(id) });
  visit("old"); talked.add("old");
  tabs.update("blank", []);
  look("谱");
  assert.deepEqual(shown(), ["chat:old","doc:谱"]);
  talked.add("blank");
  tabs.talked("blank");
  tabs.talked("blank");
  assert.deepEqual(shown(), ["chat:old","doc:谱","chat:blank"]);
  assert.deepEqual(current(), ["doc:谱"]);
});
test("单独看的空白对话有标签，打开资料后收起；聊过的不收", () => {
  const { look, visit, shown } = setup({ unused:id => id === "blank" });
  visit("a");
  visit("blank");
  look("谱");
  assert.deepEqual(shown(), ["chat:a","doc:谱"]);
  visit("a"); look("谱");
  assert.deepEqual(shown(), ["chat:a","doc:谱"]);
});
test("关当前标签先看右边再看左边，资料也算；最后一页关闭后新建", async () => {
  const { tabs, look, visit, shown, current, calls } = setup();
  visit("a"); look("谱"); visit("b"); visit("a");
  await tabs.close();
  assert.deepEqual(current(), ["doc:谱"]);
  visit("b");
  await tabs.close();
  assert.deepEqual(shown(), ["doc:谱"]);
  assert.deepEqual(calls, []);
  const only = setup();
  only.visit("a");
  await only.tabs.close();
  assert.deepEqual(only.calls, [undefined]);
  assert.deepEqual(only.shown(), ["chat:new"]);
});
test("切换失败保留原标签，侧栏删除只清理对应标签", async () => {
  const { tabs, visit, shown, errors } = setup();
  visit("missing"); visit("current");
  await tabs.close();
  assert.equal(errors.length, 1);
  assert.deepEqual(shown(), ["chat:missing","chat:current"]);
  tabs.forget("missing");
  assert.deepEqual(shown(), ["chat:current"]);
});
