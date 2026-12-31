import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readLibrary } from "../electron/ireal-library.mjs";
import { libraryChart } from "../electron/renderer/chord-sheet.js";

test("曲库只列元数据，歌单和主库独立，回收站不可见，曲库文件保持不变", t => {
  const dir = mkdtempSync(join(tmpdir(),"komo-ireal-")), file = join(dir,"test.sqlite");
  t.after(() => rmSync(dir,{force:true,recursive:true}));
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE ZSONG(ZUNIQUEID,ZTITLE,ZPLAYLIST,ZISTRASHED,ZKEYSIGNATURE,ZSTYLE,ZCOMPOSER,ZCHORDPROGRESSION);" +
    "CREATE TABLE ZPLAYLIST(Z_PK,ZNAME); INSERT INTO ZPLAYLIST VALUES(1,'练习');" +
    "INSERT INTO ZSONG VALUES ('a','测试',NULL,0,'C','Pop','','T44[C Z'),('b','测试',1,0,'C','Pop','','T44[C Z'),('c','测试',NULL,1,'C','Pop','','T44[C Z');");
  db.exec("INSERT INTO ZSONG VALUES ('d','歌单独有',1,0,'C','Pop','','T44[C Z'),('e','测试',1,0,'C','Pop','','T44[F Z');");
  db.close();
  const data = readFileSync(file);
  const rows = readLibrary(undefined,file);
  assert.equal(rows.length,4);
  assert.deepEqual(rows.filter(r=>r.copyNumber===1).map(r=>r.id).sort(),["a","d","e"]);
  assert.deepEqual(new Set(rows.map(r => r.playlist)), new Set([null,"练习"]));
  assert.ok(rows.every(r => !Object.hasOwn(r,"chart")));
  assert.equal(readLibrary("b",file).chart,"T44[C Z");
  assert.throws(()=>readLibrary("c",file), /移除/);
  assert.throws(()=>readLibrary("../c",file), /编号/);
  assert.throws(()=>readLibrary(undefined, join(dir,"missing")), /无法读取/);
  assert.deepEqual(readFileSync(file),data);
});
test("保留反复、段落、和弦低音、拍号和文字注释，注释内的分隔符不切小节", () => {
  const {blocks} = libraryChart({title:"测试", chart:"*AT44{<*74慢 | 练>F#-7/A | x }"});
  assert.equal(blocks.length,2);
  assert.equal(blocks[0].mark,"A · 4/4 · 慢 | 练");
  assert.match(blocks[0].symbols,/F#m7\/A/);
  assert.match(blocks[1].symbols,/𝄇/);
  assert.throws(()=>libraryChart({chart:""}));
});
