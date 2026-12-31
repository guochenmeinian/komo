import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { resolveInRoot } from "../files.js";

const run = promisify(execFile);
export interface Pages {
  pages: string[];
  topics?: Record<number,string>;
  printedOffset?: number;
  ocr?: boolean;
  warning?: string;
  // Blank pages were left because the OCR tools or language data were not installed.
  needsOcr?: boolean;
}

const languages = () => process.env.KOMO_OCR_LANG || "eng";

export async function ocrReady(signal: AbortSignal): Promise<boolean> {
  try {
    const options = { signal, timeout:10000 };
    await run("pdftoppm",["-v"],options);
    const {stdout,stderr} = await run("tesseract",["--list-langs"],options);
    const installed = new Set((stdout+"\n"+stderr).split(/\r?\n/).map(s => s.trim()));
    return languages().split("+").every(lang => installed.has(lang));
  } catch { signal.throwIfAborted(); return false; }
}

// Only Komo imports may have a curated page index. Ignore neighbouring JSON in external vaults.
export async function readPageIndex(pdf: string): Promise<Pages> {
  const file = resolveInRoot(dirname(pdf), basename(pdf) + ".index.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(data?.pages) || !data.pages.every((p: unknown) => typeof p === "string")) {
    throw Error("教材页索引格式无效");
  }
  return data;
}

export async function parsePdf(path: string, signal: AbortSignal): Promise<Pages> {
  const dir = await mkdtemp(join(tmpdir(),"komo-pdf-"));
  const options = { signal, timeout:60000, maxBuffer:32*1024*1024 };
  const failed: number[] = [];
  try {
    const {stdout} = await run("pdftotext",["-layout",path,"-"],options);
    const pages = stdout.split("\f").map(s => s.trim());
    if (stdout.endsWith("\f")) pages.pop();
    const blank = pages.flatMap((text,i) => text ? [] : [i]);
    if (blank.length && !await ocrReady(signal)) {
      return {pages,ocr:false,needsOcr:true,warning:"扫描页尚未识别，请检查 Poppler、Tesseract 和语言包"};
    }
    let ocr = false;
    for (const i of blank) {
      const prefix = join(dir,"page-"+(i+1));
      try {
        await run("pdftoppm",["-f",String(i+1),"-l",String(i+1),"-scale-to","2000","-singlefile","-png",path,prefix],options);
        const result = await run("tesseract",[prefix+".png","stdout","-l",languages()],options);
        pages[i] = result.stdout.trim();
        ocr = true;
      } catch { signal.throwIfAborted(); failed.push(i+1); }
      finally { await rm(prefix+".png",{force:true}); }
    }
    const listed = failed.slice(0,10).join("、") + (failed.length > 10 ? " 等" : "");
    const warning = failed.length ? `${basename(path)} 有 ${failed.length} 页识别失败（第 ${listed} 页）` : undefined;
    return {pages,ocr,warning};
  } finally { await rm(dir,{recursive:true,force:true}); }
}
