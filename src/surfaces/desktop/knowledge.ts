import { statSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { resolveInRoot } from "../files.js";
import { readNote, viewFolder } from "./folder.js";
import { ocrReady, parsePdf, readPageIndex, type Pages } from "./pdf-index.js";
import { NEEDS_OCR, TextIndex } from "./text-index.js";

type Book = { name: string; path: string; imported?: boolean };
type Job = { source: string; stamp: string; load: () => Promise<Pages> };

// One instance per active workspace. Only the coordinator touches source files.
export class Knowledge {
  private readonly index: TextIndex;
  private readonly controller = new AbortController();
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, string>();
  private scanning?: Promise<Book[]>;
  private processing?: Promise<void>;

  /** curated：root 是 Komo 自己的知识库，教材旁边的页索引可信 */
  constructor(directory: string, readonly root: string, private catalog: () => Book[], private readonly curated = false) {
    this.index = new TextIndex(directory, root);
  }

  close() {
    this.controller.abort();
    this.index.close();
  }

  indexedBook(source: string) { return this.index.book(source); }

  refresh() {
    this.scanning ??= this.scan().finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  private async scan() {
    const view = await viewFolder(this.root);
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const books: Book[] = [];
    const imports = this.catalog();
    const imported = new Set(imports.map(b => b.name));
    const old = this.index.stamps();
    const seen = new Set<string>();
    // Only probe the tools while some book is still waiting for them.
    const retryOcr = [...old.values()].some(s => s.endsWith(NEEDS_OCR)) && await ocrReady(signal);

    const schedule = (source: string, file: string, kind: "note" | "pdf" | "import") => {
      seen.add(source);
      let stamp = "";
      try {
        const path = kind === "import" ? file : resolveInRoot(this.root, file);
        const stat = statSync(path);
        stamp = [stat.mtimeMs, stat.size].join(":");
        const side = (kind === "import" || (kind === "pdf" && this.curated)) && statSync(path + ".index.json", { throwIfNoEntry: false });
        if (kind !== "note") {
          books.push({ name: source, path, imported: kind === "import" });
          stamp += ":" + kind + ":" + (side ? side.mtimeMs : process.env.KOMO_OCR_LANG || "eng");
        }
        const saved = old.get(source);
        const waiting = saved === stamp + NEEDS_OCR;
        if (saved === stamp || (waiting && !retryOcr) || this.jobs.get(source)?.stamp === stamp || this.errors.get(source) === stamp) return;
        this.errors.delete(source);
        // A book waiting for OCR is unchanged, so keep its text searchable until the retry is saved.
        if (saved !== undefined && !waiting) this.index.remove(source);
        if (stat.size > 50 * 1024 * 1024) throw Error("文件过大");
        const load = async () => {
          if (kind === "note") return { pages: [await readNote(this.root, source)] };
          return side ? readPageIndex(path) : parsePdf(path, signal);
        };
        this.jobs.set(source, { source, stamp, load });
      } catch {
        this.index.remove(source);
        this.jobs.delete(source);
        this.errors.set(source, stamp);
      }
    };
    for (const name of view.notes) schedule(name, name, "note");
    for (const book of imports) schedule(book.name, book.path, "import");
    for (const name of view.docs) {
      if (/\.pdf$/i.test(name)) schedule(imported.has(name) ? "./" + name : name, name, "pdf");
    }
    for (const name of old.keys()) if (!seen.has(name)) this.index.remove(name);
    for (const name of this.jobs.keys()) if (!seen.has(name)) this.jobs.delete(name);
    for (const name of this.errors.keys()) if (!seen.has(name)) this.errors.delete(name);

    if (this.jobs.size && !this.processing) {
      this.processing = this.run().finally(() => { this.processing = undefined; });
    }
    return books;
  }

  private async run() {
    const signal = this.controller.signal;
    while (!signal.aborted && this.jobs.size) {
      const job = this.jobs.values().next().value!;
      try {
        const data = await job.load();
        if (!signal.aborted && this.jobs.get(job.source) === job) {
          this.index.save(job.source, job.stamp + (data.needsOcr ? NEEDS_OCR : ""), data);
        }
      } catch {
        if (this.jobs.get(job.source) === job) this.errors.set(job.source, job.stamp);
      }
      if (this.jobs.get(job.source) === job) this.jobs.delete(job.source);
    }
  }

  async search(raw: string, offset = 0) {
    const query = raw.trim().slice(0, 200);
    if (!query || !Number.isSafeInteger(offset) || offset < 0) throw Error("请检查检索词和起始位置");
    await this.refresh();
    // Give small updates a chance to complete without blocking a search behind a scanned book.
    if (this.processing) await Promise.race([this.processing, sleep(500, undefined, { ref: false })]);
    this.controller.signal.throwIfAborted();
    const result = this.index.search(query, offset);
    if (this.errors.size) result.warnings.push(this.errors.size + " 个文件未能索引");
    return { ...result, pending: this.jobs.size > 0 };
  }
}
