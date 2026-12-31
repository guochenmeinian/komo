import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";

// iReal Pro for macOS stores separate copies for playlist entries. Read a fresh
// snapshot on demand, including WAL changes, without ever opening for writing.
const file = join(homedir(), "Library/Containers/com.massimobiolcati.irealbookmac/Data/Library/Application Support/iReal Pro/iRealPro.sqlite");
export function readLibrary(id, path = file) {
  if (id !== undefined && (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(id))) throw Error("无效的 iReal Pro 曲目编号");
  let db;
  try {
    db = new DatabaseSync(path, { readOnly:true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    if (id === undefined) {
      return db.prepare("SELECT s.ZUNIQUEID AS id, s.ZTITLE AS title, s.ZCOMPOSER AS composer, s.ZKEYSIGNATURE AS key, " +
        "s.ZSTYLE AS style, p.ZNAME AS playlist, " +
        "ROW_NUMBER() OVER (PARTITION BY s.ZTITLE,s.ZCOMPOSER,s.ZKEYSIGNATURE,s.ZSTYLE,s.ZCHORDPROGRESSION " +
        "ORDER BY s.ZPLAYLIST IS NOT NULL,s.ZUNIQUEID) AS copyNumber FROM ZSONG s LEFT JOIN ZPLAYLIST p ON s.ZPLAYLIST=p.Z_PK " +
        "WHERE COALESCE(s.ZISTRASHED,0)=0 AND s.ZUNIQUEID IS NOT NULL AND (s.ZPLAYLIST IS NULL OR p.ZNAME IS NOT NULL) " +
        "ORDER BY s.ZTITLE COLLATE NOCASE, s.ZCOMPOSER").all();
    }
    // 速度这一列旧版没有，所以整行取出来再挑
    const row = db.prepare("SELECT * FROM ZSONG WHERE COALESCE(ZISTRASHED,0)=0 AND ZUNIQUEID=?").get(id);
    if (row?.ZCHORDPROGRESSION) return { title:row.ZTITLE, chart:row.ZCHORDPROGRESSION, composer:row.ZCOMPOSER || "", key:row.ZKEYSIGNATURE || "C", style:row.ZSTYLE || "", tempo:Number(row.ZPLAYERTEMPO) || 0 };
  } catch {
    throw Error("无法读取本机 iReal Pro 曲库，请检查安装和访问权限，或打开 MusicXML。");
  } finally { db?.close(); }
  throw Error("曲目已移除或没有和弦谱，请重新选曲。");
}
