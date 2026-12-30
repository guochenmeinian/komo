import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatTabs } from "../electron/renderer/chat-tabs.js";

function setup(options = {}) {
  function el() {
    return {
      children: [], dataset:{}, style:{setProperty(){}}, classList:{toggle(){}}, scrollIntoView(){},
      setAttribute(key,value) { this[key] = String(value); },
      append(...nodes) { for (const n of nodes) { this.children.push(n); n.parent = this; } },
      remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    };
  }
  const nodes = { chatTabs:el(),openTabs:el() };
  const calls = [], errors = [];
  const tabs = createChatTabs({$:id=>nodes[id], el, icon:el, home:()=>calls.push("home"), onError:e=>errors.push(e), ...options,
    async switchTo(id) {
      if (id === "missing") throw Error("会话已移除");
      calls.push(id);
      tabs.update(id || "new",[]);
    }
  });
  return { tabs, calls, errors, list:nodes.chatTabs.children };
}

test("重复打开会话只选中一个标签，离开最近列表仍保留，改名同步", async () => {
  const {tabs,list,calls} = setup();
  tabs.update("a",[{id:"a",title:"练习"}]);
  tabs.update("b",[]);
  tabs.update("a",[{id:"a",title:"新标题"}]);
  assert.deepEqual(list.map(n=>n.dataset.session), ["a","b"]);
  const first = list[0].children[0].children[0];
  assert.equal(first.title,"新标题");
  assert.equal(first["aria-current"],"true");
  tabs.document(true);
  assert.equal(first["aria-current"],"false");
  first.onclick();
  assert.deepEqual(calls,["home"]);
  await tabs.close("b");
  assert.deepEqual(calls,["home"]);
  assert.equal(list.length,1);
});
test("关当前标签先选右边再选左边，最后一页关闭后新建，未执行删除会话", async () => {
  const {tabs,list,calls} = setup();
  for (const id of ["a","b","c","b"]) tabs.update(id,[]);
  await tabs.close();
  await tabs.close();
  await tabs.close();
  assert.deepEqual(calls,["c","a",undefined]);
  assert.deepEqual(list.map(n=>n.dataset.session),["new"]);
});
test("切换失败保留原标签，侧栏删除只清理对应标签", async () => {
  const {tabs,list,errors} = setup();
  tabs.update("missing",[]);
  tabs.update("current",[]);
  await tabs.close();
  assert.equal(errors.length,1);
  assert.equal(list.length,2);
  tabs.forget("missing");
  assert.equal(list[0].dataset.session,"current");
});

test("没聊过的对话用资料名，重复打开同一份资料只留一个标签", () => {
  const docs = { a:["谱"], b:["谱"], c:["谱"], d:["论文","谱"] };
  const {tabs,list} = setup({ materials:id=>docs[id].map(name=>({key:name,name})), unused:id=>id!=="a" });
  tabs.update("a",[{id:"a",title:"聊过的"}]);
  tabs.update("d",[]);
  tabs.update("b",[]);
  tabs.update("c",[]);
  assert.deepEqual(list.map(n=>n.dataset.session), ["a","d","c"]);
  assert.deepEqual(list.map(n=>n.children[0].children[0].children[1].textContent), ["聊过的","论文 +1","新对话"]);
});
