// One image budget per message, shared by pinned crops and the active PDF.
export const IMAGE_LIMIT = 4;
export const CONTEXT = "\n\n[komo selection]\n";

// Choose by relevance, then present pages in reading order.
export function selectPages(total, current, limit, question = "") {
  const numbers = new Set();
  const add = n => { if (n > 0 && n <= total && numbers.size < limit) numbers.add(n); };
  for (const match of question.matchAll(/(?:第\s*(\d+)\s*页|\bpage\s*(\d+))/gi)) add(Number(match[1] || match[2]));
  add(current);
  add(1);
  add(total);
  for (let n = 2; n <= total && numbers.size < limit; n++) add(n);
  return [...numbers].sort((a, b) => a - b);
}

// Render at send time. Keep the on-screen canvas and scroll position intact.
export async function documentPages(doc, name, current, limit, question) {
  const numbers = selectPages(doc.numPages, current, limit, question);
  const parts = [];
  const all = numbers.length === doc.numPages;
  for (const n of numbers) {
    const page = await doc.getPage(n);
    const unit = page.getViewport({scale:1});
    const viewport = page.getViewport({scale:1800 / Math.max(unit.width,unit.height)});
    const image = document.createElement("canvas");
    image.width = Math.ceil(viewport.width);
    image.height = Math.ceil(viewport.height);
    await page.render({canvas:image, viewport}).promise;
    const content = await page.getTextContent();
    parts.push({label:name, image, text:"第 " + n + " 页 / 共 " + doc.numPages + " 页" +
      (n === current ? "（当前阅读页）" : "") + (all ? "" : "（仅附部分页面）") + "\n" + content.items.map(x => x.str).join(" ").slice(0,5000)});
  }
  return parts;
}

export async function prepareStudy(values, id, question, ask) {
  const files = [], excerpts = [];
  const pdf = values.find(value => value.pages);
  const remaining = IMAGE_LIMIT - values.filter(value => !value.pages && value.image).length;
  const parts = pdf ? [...values.filter(v => v !== pdf), ...await pdf.pages(remaining, question)] : values;
  const limit = Math.floor(12000 / Math.max(1, parts.length));
  for (const value of parts) {
    if (value.image) {
      const blob = await new Promise(resolve => value.image.toBlob(resolve, "image/png"));
      if (!blob) throw Error("图片生成失败，请重试");
      files.push(await ask("studyClip", id, new Uint8Array(await blob.arrayBuffer())));
    }
    excerpts.push({ source: value.label, excerpt: value.text?.length > limit ? value.text.slice(0,limit) + "…（节选）" : value.text, image: value.image ? files.length : undefined });
  }
  return { files, suffix: excerpts.length ? CONTEXT + JSON.stringify(excerpts) : "" };
}
