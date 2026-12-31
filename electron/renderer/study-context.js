// One image budget per message, shared by pinned crops and the active PDF.
export const IMAGE_LIMIT = 4;
export const CONTEXT = "\n\n[komo selection]\n";

// Only explicit page requests render images up front. Other questions can use document_read.
export function selectPages(total, current, limit, question = "") {
  const numbers = new Set();
  const add = n => { if (n > 0 && n <= total && numbers.size < limit) numbers.add(n); };
  for (const match of question.matchAll(/(?:第\s*(\d+)\s*页|\bpage\s*(\d+))/gi)) add(Number(match[1] || match[2]));
  if (/(?:这|本|当前|此)(?:一)?页|(?:这|本)张谱|当前谱面|讲讲内容|\b(?:this|current) page\b/i.test(question)) add(current);
  return [...numbers].sort((a,b)=>a-b);
}

// Render at send time. Keep the on-screen canvas and scroll position intact.
export async function documentPages(doc, name, current, limit, question) {
  const numbers = selectPages(doc.numPages, current, limit, question);
  if (!numbers.length) return [{label:name,kind:"pdf",active:true,page:current,pagesTotal:doc.numPages}];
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

    parts.push({label:name, image, text:"第 " + n + " 页 / 共 " + doc.numPages + " 页" +
      (n === current ? "（当前阅读页）" : "") + (all ? "" : "（仅附部分页面）")});
  }
  return parts;
}

export async function prepareStudy(values, id, question, ask) {
  const files = [], excerpts = [];
  const pdf = values.find(value => value.pages);
  const remaining = IMAGE_LIMIT - values.filter(value => !value.pages && value.image).length;
  if (remaining < 0) throw Error("一次最多发送四张谱面图片，请减少引用");
  const parts = pdf ? [...values.filter(v => v !== pdf), ...await pdf.pages(remaining, question)] : values;
  const limit = Math.floor(12000 / Math.max(1, parts.filter(v => v.text).length));
  for (const value of parts) {
    if (value.image) {
      const blob = await new Promise(resolve => value.image.toBlob(resolve, "image/png"));
      if (!blob) throw Error("图片生成失败，请重试");
      files.push(await ask("studyClip", id, new Uint8Array(await blob.arrayBuffer())));
    }
    excerpts.push({ page:value.page, pages:value.pagesTotal, chart:value.chart, source: value.label, kind:value.kind, range:value.range, path:value.path, active:value.active, excerpt: value.text?.length > limit ? value.text.slice(0,limit) + "…（节选）" : value.text, image: value.image ? files.length : undefined });
  }
  return { files, suffix: excerpts.length ? CONTEXT + JSON.stringify(excerpts) : "" };
}

// Normalize older labels only while displaying them. New messages carry typed references.
export function sourceInfo({ source = "", kind, range }) {
  if (!kind && typeof source === "string") {
    const chart = /^(.*?) · 和弦谱 · (全曲|第 [0-9–]+ 小节)$/.exec(source) || /^《(.+)》和弦谱(?:（(.+)）)?$/.exec(source);
    if (chart) return {kind:"chart", title:chart[1], range:chart[2] === "全曲" ? undefined : chart[2]};
    if (source.startsWith("笔记 · ")) return {kind:"note",title:source.slice(5).replace(/ · 选中内容$/, ""),range:source.endsWith(" · 选中内容") ? "节选" : undefined};
    if (source === "对话笔记" || /\.md$/i.test(source)) kind = "note";
  }
  return {kind:kind === "chart" || kind === "note" ? kind : "file",title:source,range};
}

// Read without changing the visible reader, zoom or selection.
export async function inspectPdf(doc,{action,page=1,query,crop}) {
  const pages=doc.numPages;
  if (!Number.isInteger(page)||page<1||page>pages) throw Error("页码超出范围");
  if (action==="view") {
    const {x,y,width:w,height:h}=crop ?? {x:0,y:0,width:1,height:1};
    if (!(x>=0 && y>=0 && w>=.02 && h>=.02 && x+w<=1 && y+h<=1)) throw Error("截图范围应在页内，宽高至少为 0.02");
    const p=await doc.getPage(page), unit=p.getViewport({scale:1});
    const viewport=p.getViewport({scale:Math.min(8,1800/Math.max(w*unit.width,h*unit.height))});
    const canvas=document.createElement("canvas");
    canvas.width=Math.ceil(viewport.width*w);
    canvas.height=Math.ceil(viewport.height*h);
    await p.render({canvas,viewport,transform:[1,0,0,1,-viewport.width*x,-viewport.height*y]}).promise;
    return {page,pages,crop,png:canvas.toDataURL("image/png").split(",")[1]};
  }
  const needle=query?.trim().toLowerCase();
  if(action==="search"&&!needle) throw Error("请提供检索词");
  const matches=[], scanned=[];
  let n=page;
  for(;n<=pages && n<page+20;n++) {
    const content=await (await doc.getPage(n)).getTextContent();
    const text=content.items.map(i=>i.str).join(" ").trim();
    if(!text) scanned.push(n);
    const at=action==="search"?text.toLowerCase().indexOf(needle):0;
    if(at>=0) matches.push({page:n,excerpt:text.slice(Math.max(0,at-80),at+240)});
  }
  return {pages,matches,no_text_layer:scanned,next_page:n<=pages?n:null};
}
