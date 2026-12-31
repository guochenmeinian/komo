import { inspectPdf } from "./study-context.js";

export async function pdfTask(data) {
  const api=await import("./pdf.mjs");
  api.GlobalWorkerOptions.workerSrc=new URL("./pdf.worker.mjs",import.meta.url).href;
  return api.getDocument({data,isEvalSupported:false,useSystemFonts:true,useWasm:false,enableXfa:false,
    wasmUrl:new URL("./pdf/decode/",import.meta.url).href,cMapUrl:new URL("./pdf/cmaps/",import.meta.url).href,
    standardFontDataUrl:new URL("./pdf/fonts/",import.meta.url).href});
}

// OCR is a locator. For notation the assistant always has access to the source page.
export function indexedPages({pages,topics={},printedOffset,ocr=true},{action,page=1,query}) {
  const word=query?.trim().toLowerCase();
  if(action==="search" && !word) throw Error("请提供检索词");
  if(page<1 || page>pages.length) throw Error("页码超出范围");
  const matches=[], no_text_layer=[];
  let n=page;
  for(;n<=pages.length;n++) {
    const topic=topics[n], text=[topic,pages[n-1]].filter(Boolean).join(" ").replace(/\s+/g," ");
    if(!text) no_text_layer.push(n);
    const at=action==="search"?text.toLowerCase().indexOf(word):0;
    if(at<0 || (action==="outline" && !topic && Object.keys(topics).length)) continue;
    matches.push({page:n,printed:printedOffset==null?undefined:n+printedOffset,topic,excerpt:text.slice(Math.max(0,at-60),at+150)});
    if(matches.length===20) {n++;break;}
  }
  return {pages:pages.length,matches,next_page:n<=pages.length?n:null,ocr,no_text_layer};
}

async function extractText(bytes) {
  const task=await pdfTask(new Uint8Array(bytes));
  try {
    const doc=await task.promise, pages=[];
    for(let i=1;i<=doc.numPages;i++) {
      const page=await doc.getPage(i);
      const text=await page.getTextContent();
      pages.push(text.items.map(x=>x.str).join(" ").trim());
      page.cleanup();
    }
    return {pages,ocr:false};
  } finally { await task.destroy(); }
}

export function bookShelf({$,el,icon,ask,row,toast,open,folder,openNote}) {
  const tree=$("booksTree");
  const search=el("input","book-search"), results=el("div","book-list");
  search.type="search";
  search.maxLength=200;
  search.placeholder="搜索笔记和教材";
  search.setAttribute("aria-label",search.placeholder);
  search.hidden=true;
  // 平时只是标题旁的小图标，点了才出现输入框
  const find=$("knowledgeFind"), toggle=$("folderToggle");
  function reveal(on) {
    search.hidden=!on;
    find.setAttribute("aria-expanded",on);
    if(on) {
      if(toggle.getAttribute("aria-expanded")==="false") toggle.click();
      return search.focus();
    }
    if(search.value) { search.value=""; search.oninput(); }
  }
  find.onclick=()=>reveal(search.hidden);
  search.onkeydown=e=>{ if(e.key==="Escape" && !e.isComposing) { e.stopPropagation(); reveal(false); find.focus(); } };
  search.onblur=()=>{ if(!search.value) setTimeout(()=>{ if(document.activeElement!==search && document.activeElement!==find) reveal(false); }); };
  tree.append(search,results);
  let books=[], generation=0, timer;
  const cache=new Map();

  async function indexOf(book) {
    if (cache.size>=6 && !cache.has(book.name)) cache.delete(cache.keys().next().value);
    if (!cache.has(book.name)) cache.set(book.name,ask("indexedBook",book.name).then(index=>index ?? ask("studyFile",book.path).then(extractText)).catch(e=>{
      cache.delete(book.name);
      throw e;
    }));
    return cache.get(book.name);
  }

  async function inspectBook(args) {
    if (args.action==="list") return {books:books.map(b=>b.name)};
    if (args.action==="search_library") return ask("knowledgeSearch",args.query,args.offset??0);
    const book=books.find(b=>b.name===args.book);
    if(!book) throw Error("未找到文档，请先用 list 查看完整书名");
    if(args.action!=="view") return {source:book.name,...indexedPages(await indexOf(book),args)};
    const task=await pdfTask(new Uint8Array(await ask("studyFile",book.path)));
    try {
      return {source:book.name,...await inspectPdf(await task.promise,args)};
    } finally { await task.destroy(); }
  }

  function jump(book,page) {
    open(book,page).catch(e=>toast(e.message));
  }
  function pageButton(book,hit,query) {
    const button=el("button","book-hit");
    const title=hit.topic || hit.excerpt.trim();
    button.type="button";
    button.append(el("b","",String(hit.page)),el("span","",title || "查看原页"));
    if (query && hit.topic) button.append(el("small","",hit.excerpt.replace(hit.topic,"").trim()));
    button.title=book.name+" · PDF 第 "+hit.page+" 页"+(hit.printed?" · 书页 "+hit.printed:"");
    button.onclick=()=>jump(book,hit.page);
    return button;
  }
  function entry(book,expand) {
    return row({name:book.name.replace(/\.pdf$/i,""),mark:icon("book",14),run:()=>jump(book),
      actions:expand?[["chevron-right","查看章节",expand]]:[]});
  }
  async function pages(book,host,query,ticket,page=1) {
    do {
      const data=await inspectBook({action:query?"search":"outline",book:book.name,query,page});
      if(ticket!==generation) return;
      for(const hit of data.matches) host.append(pageButton(book,hit,query));
      if(!data.ocr && data.no_text_layer?.length && !host.childElementCount)
        host.append(el("small","book-empty","扫描页没有文字层，可打开原页查看"));
      page=data.next_page;
      if (page && host.childElementCount) {
        const more=el("button","book-more","继续查看");
        more.onclick=()=>{more.remove();pages(book,host,query,ticket,page).catch(e=>toast(e.message));};
        host.append(more);
        break;
      }
    } while(page);
  }
  async function draw(ticket,offset=0) {
    const query=search.value.trim();
    $("folderTree").hidden=!!query;
    if(!offset) results.replaceChildren();
    if(!query) {
      for(const book of books.filter(b=>b.imported)) {
        const host=el("div","book-topics");
        host.hidden=true;
        results.append(entry(book,()=>{
          host.hidden=!host.hidden;
          if(!host.hidden && !host.childElementCount) pages(book,host,"",ticket).catch(e=>toast(e.message));
        }),host);
      }
      return;
    }
    const status=el("small","book-empty","正在查找…");
    results.append(status);
    let data;
    try { data=await inspectBook({action:"search_library",query,offset}); }
    catch(e) { if(ticket===generation) status.textContent=e.message; return; }
    if(ticket!==generation) return;
    status.remove();
    for(const hit of data.results) {
      const at=hit.excerpt.toLowerCase().indexOf(query.toLowerCase());
      if(at>30) hit.excerpt="…"+hit.excerpt.slice(at-18);
      const book=books.find(b=>b.name===hit.source);
      if(hit.page && !book) continue;
      const button=book ? pageButton(book,hit,query) : el("button","book-hit");
      if(!book) {
        button.type="button";
        button.onclick=()=>openNote(hit.source);
        button.append(icon("book",14),el("span","",hit.topic || hit.excerpt));
        if(hit.topic) button.append(el("small","",hit.excerpt.replace(/^#+\s*/,"").replace(hit.topic,"").trim()));
      }
      const source=el("small","",hit.source);
      button.prepend(source);
      results.append(button);
    }
    if(!results.childElementCount && !data.pending) results.append(el("small","book-empty","没有匹配结果"));
    if(data.next_offset!=null) {
      const more=el("button","book-more","更多结果");
      more.onclick=()=>{more.remove();draw(ticket,data.next_offset).catch(e=>toast(e.message));};
      results.append(more);
    }
    if(data.pending) {
      results.append(el("small","book-empty","正在建立索引…"));
      if(!offset) timer=setTimeout(()=>draw(ticket).catch(e=>toast(e.message)),2000);
    }
    for(const warning of data.warnings) results.append(el("small","book-empty",warning));
  }
  search.oninput=()=>{
    clearTimeout(timer);
    const ticket=++generation;
    timer=setTimeout(()=>draw(ticket).catch(e=>toast(e.message)),220);
  };
  let ready, revision=0;
  async function refresh(moved) {
    const id=++revision;
    clearTimeout(timer);
    cache.clear();
    if(moved) {
      generation++;
      books=[];
      results.replaceChildren();
      search.value="";
      $("folderTree").hidden=false;
    }
    const list=await ask("knowledgeBooks");
    if(id!==revision) return;
    books=list;
    await draw(++generation);
  }
  const inspect=async args=>{await folder.ready;await ready;return inspectBook(args);};
  inspect.add=async()=>{
    try {
      if (!await ask("chooseBooks")) return;
      reveal(false);
      if (toggle.getAttribute("aria-expanded")==="false") toggle.click();
      await folder.reload();
    } catch(e) { toast(e.message); }
  };
  inspect.outline=async(name,host)=>{
    try {
      await ready;
      const book=books.find(b=>b.name===name);
      if(book) await pages(book,host,"",generation);
      if(!host.childElementCount) host.append(el("small","book-empty","这份 PDF 没有章节信息"));
    } catch(e) { toast(e.message); }
  };
  inspect.refresh=(view,moved)=>{ready=refresh(moved).catch(e=>toast(e.message));};
  return inspect;
}
