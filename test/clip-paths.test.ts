import assert from "node:assert/strict";
import { test } from "node:test";
import { nativePrompt } from "../src/engines/transcript.js";
import { hideClipPaths } from "../src/harness/context.js";

const clip = "- /data/workspaces/attachments/1234abcd/selection-12345678-1111-4222-8333-123456789abc.png";
const said = '讲讲和弦进行\n\n[komo selection]\n[{"source":"谱.pdf","image":1}]';

test("随消息发送的谱面图片不再给模型看文件路径，其他附件照常", () => {
  assert.equal(hideClipPaths(`${said}\n\n[attached files]\n${clip}`), said);
  assert.equal(hideClipPaths(`${said}\n\n[attached files]\n${clip}\n- /tmp/练习.txt`), `${said}\n\n[attached files]\n- /tmp/练习.txt`);
  assert.equal(hideClipPaths("看看\n\n[attached files]\n- /tmp/a.png"), "看看\n\n[attached files]\n- /tmp/a.png");
  assert.equal(hideClipPaths("普通消息"), "普通消息");
  const native = nativePrompt({ text: `${said}\n\n[attached files]\n${clip}`, history: [{ role: "user", content: `${said}\n\n[attached files]\n${clip}`, timestamp: 0 }], context: "" }, false);
  assert.ok(!native.includes("selection-12345678"));
});
