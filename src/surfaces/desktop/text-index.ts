import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Pages } from "./pdf-index.js";

const PAGE_SIZE = 10;
const EXCERPT = 600;
// Suffix on the stamp of a book whose scanned pages still need OCR.
export const NEEDS_OCR = ":needs-ocr";
type Passage = { source: string; page: number | null; printed: number | null; topic: string; body: string };

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replaceAll("♯", "#").replaceAll("♭", "b");
}

// Index single Han characters as well as pairs. Keep chord names such as C#m7 together.
function terms(text: string, indexing = false) {
  const words = normalize(text).match(/\p{Script=Han}+|[a-z0-9]+(?:#[a-z0-9]*)?|[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap(word => {
    if (!/^\p{Script=Han}/u.test(word)) return [word.replace("#", "sharp")];
    const chars = Array.from(word);
    if (chars.length === 1) return chars;
    const pairs = chars.slice(1).map((c, i) => chars[i] + c);
    return indexing ? [...pairs, ...chars] : pairs;
  });
}

// A row is a real location. Only trim the snippet after the search has found a match.
function* passages(source: string, data: Pages): Generator<Passage> {
  if (/\.pdf$/i.test(source)) {
    for (const [i, body] of data.pages.entries()) {
      const page = i + 1;
      yield { source, page, printed: data.printedOffset == null ? null : page + data.printedOffset,
        topic: data.topics?.[page] ?? "", body };
    }
    return;
  }
  for (const body of data.pages[0].split(/(?=^#{1,6}[ \t]+)/m)) {
    const topic = body.match(/^#{1,6}[ \t]+(.+)/)?.[1].slice(0, 150) ?? "";
    yield { source, page: null, printed: null, topic, body };
  }
}

function snippet({ source, topic, page, printed, body }: Passage, query: string) {
  const text = body.replace(/\s+/g, " ").trim();
  const folded = normalize(text);
  let at = folded.indexOf(normalize(query));
  if (at < 0) {
    for (const word of terms(query)) {
      at = folded.indexOf(word);
      if (at >= 0) break;
    }
  }
  const start = Math.max(0, at - 80);
  const excerpt = (start ? "…" : "") + text.slice(start, start + EXCERPT) + (start + EXCERPT < text.length ? "…" : "");
  return { source, topic, page, printed, excerpt };
}

export class TextIndex {
  private readonly db: DatabaseSync;
  private readonly fts: boolean;

  constructor(directory: string, root: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // Some standalone Node builds omit FTS5. Keep those caches separate from Electron.
    const probe = new DatabaseSync(":memory:");
    this.fts = !!probe.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS enabled").get()?.enabled;
    probe.close();
    const key = createHash("sha256").update(root).digest("hex");
    this.db = new DatabaseSync(join(directory, key + (this.fts ? ".sqlite" : "-plain.sqlite")));
    if (!this.fts) {
      this.db.function("matches", (value, query) => {
        const text = normalize(String(value));
        if (text.includes(normalize(String(query)))) return 1;
        const words = new Set(terms(text, true));
        return Number(terms(String(query)).some(word => words.has(word)));
      });
    }
    const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      // The old chunk cache has no source material of its own. Rebuild from original files.
      this.db.exec(`
        BEGIN;
        DROP TABLE IF EXISTS search;
        DROP TABLE IF EXISTS chunks;
        DROP TABLE IF EXISTS files;
        CREATE TABLE files(source TEXT PRIMARY KEY, stamp TEXT, warning TEXT, ocr INTEGER);
        CREATE TABLE passages(id INTEGER PRIMARY KEY, source TEXT, page INTEGER, printed INTEGER, topic TEXT, body TEXT);
        CREATE INDEX by_source ON passages(source, page);
        ${this.fts ? "CREATE VIRTUAL TABLE search USING fts5(title, heading, body);" : ""}
        PRAGMA user_version=2;
        COMMIT;
      `);
    } else if (version === 1) {
      // Version 1 stopped at the first failed page. Give those books one more pass.
      this.db.exec(`
        BEGIN;
        UPDATE files SET stamp = stamp || '${NEEDS_OCR}' WHERE warning IS NOT NULL;
        PRAGMA user_version=2;
        COMMIT;
      `);
    }
  }

  close() { this.db.close(); }

  stamps() {
    return new Map(this.db.prepare("SELECT source, stamp FROM files").all().map(r => [String(r.source), String(r.stamp)]));
  }

  remove(source: string) {
    if (this.fts) this.db.prepare("DELETE FROM search WHERE rowid IN (SELECT id FROM passages WHERE source=?)").run(source);
    this.db.prepare("DELETE FROM passages WHERE source=?").run(source);
    this.db.prepare("DELETE FROM files WHERE source=?").run(source);
  }

  save(source: string, stamp: string, data: Pages) {
    const insert = this.db.prepare("INSERT INTO passages(source,page,printed,topic,body) VALUES(?,?,?,?,?)");
    const index = this.fts && this.db.prepare("INSERT INTO search(rowid,title,heading,body) VALUES(?,?,?,?)");
    this.db.exec("BEGIN");
    try {
      this.remove(source);
      for (const p of passages(source, data)) {
        const { lastInsertRowid } = insert.run(source, p.page, p.printed, p.topic, p.body);
        if (index) index.run(lastInsertRowid, ...[source, p.topic, p.body].map(s => terms(s, true).join(" ")));
      }
      this.db.prepare("INSERT INTO files VALUES(?,?,?,?)").run(source, stamp, data.warning || null, Number(data.ocr ?? true));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  book(source: string): Pages | null {
    const rows = this.db.prepare("SELECT * FROM passages WHERE source=? AND page IS NOT NULL ORDER BY page").all(source) as Passage[];
    if (!rows.length) return null;
    const topics: Record<number, string> = {};
    for (const r of rows) if (r.topic) topics[r.page!] = r.topic;
    const ocr = !!this.db.prepare("SELECT ocr FROM files WHERE source=?").get(source)?.ocr;
    return { pages: rows.map(r => r.body), topics, ocr,
      printedOffset: rows[0].printed == null ? undefined : rows[0].printed - 1 };
  }

  search(query: string, offset: number) {
    const tokens = [...new Set(terms(query))].slice(0, 48);
    let rows: Passage[];
    if (!tokens.length) rows = [];
    else if (this.fts) {
      const match = tokens.map(t => '"' + t + '"').join(" OR ");
      rows = this.db.prepare(`
        SELECT p.* FROM search JOIN passages p ON p.id=search.rowid
        WHERE search MATCH ?
        ORDER BY (instr(lower(p.topic),?) OR instr(lower(p.body),?)) DESC, bm25(search,3,5,1), p.id
        LIMIT ? OFFSET ?
      `).all(match, query.toLowerCase(), query.toLowerCase(), PAGE_SIZE + 1, offset) as Passage[];
    } else {
      rows = this.db.prepare(`
        SELECT *, 3*matches(source,?) + 5*matches(topic,?) + matches(body,?) AS relevance
        FROM passages WHERE relevance > 0 ORDER BY relevance DESC, id LIMIT ? OFFSET ?
      `).all(query, query, query, PAGE_SIZE + 1, offset) as Passage[];
    }
    const warnings = this.db.prepare("SELECT DISTINCT warning FROM files WHERE warning IS NOT NULL").all().map(r => String(r.warning));
    return { results: rows.slice(0, PAGE_SIZE).map(row => snippet(row, query)),
      next_offset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null, warnings };
  }
}
