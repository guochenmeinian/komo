import { pdfTask } from "./books.js";
import { createBacking } from "./backing.js";
import { inspectPdf, documentPages, IMAGE_LIMIT } from "./study-context.js";
import { chordSheet, libraryChart, guitarChart } from "./chord-sheet.js";
import { engrave } from "./engrave.js";
const PAGE_BARS = 18;
// Only the visible page is painted. Keep the page, selection and zoom on the tab.
const localSong = /^ireal:([a-zA-Z0-9-]{1,100})$/;
export const readable = path => localSong.test(path) || /\.(pdf|txt|tab|gp[3-8]?|gpx|musicxml|xml|mxl)$/i.test(path);

function tabBars(staff) {
  const strings = staff.tuning.length;
  if (!strings) throw Error("这条音轨没有吉他指法，请切换音轨。");
  return staff.bars.map(bar => {
    const events = new Map();
    for (const voice of bar.voices) for (const beat of voice.beats) {
      const column = events.get(beat.playbackStart) ?? Array(strings).fill("-");
      for (const n of beat.notes) if (n.string > 0 && n.string <= strings) column[strings - n.string] = n.isDead ? "x" : String(n.fret);
      events.set(beat.playbackStart, column);
    }
    const columns = [...events].sort(([a], [b]) => a - b).map(([, notes]) => notes);
    const tab = Array.from({ length: strings }, (_, i) => i + 1 + " │-" +
      columns.map(col => col[i].padEnd(Math.max(...col.map(s => s.length)) + 1, "-")).join("") + "│").join("\n");
    return { tab };
  });
}

export function createReader({ $, el, ask, changed, focusChat, send, now, back }) {
  const paper = $("paper"), tracks = $("trackSelect");
  let selectedText = "";
  let api, staff, chart, item, pdf, task, painting, shown, unit, generation = 0, lines, blocks, text, canvas;
  const backing = createBacking({ $, el, now, back, changed: what => what === "paint" ? paint() : changed() });
  function release() {
    backing.close();
    $("readerChart").hidden = true;
    $("pager").hidden = false;
    ++generation;
    clearTimeout(timer);
    selectedText = "";
    painting?.cancel();
    task?.destroy().catch(() => {});
    chart = staff = painting = shown = unit = task = pdf = lines = blocks = item = canvas = null;
    text = "";
    paper.replaceChildren();
    tracks.onchange = null;
    tracks.replaceChildren();
    tracks.hidden = true;
  }
  function fail(error, version) {
    if (version !== generation) return;
    text = "";
    paper.replaceChildren(el("p", "read-error", error.message || "无法打开文件"));
    changed();
  }
  async function open(next) {
    release();
    window.komo.reading(!!next);
    if (!next) return;
    item = next;
    const version = generation;
    $("pageCount").textContent = "…";
    try {
      const id = localSong.exec(item.path)?.[1];
      if (id) {
        const source = await ask("iRealLibrary", id);
        if (generation !== version) return;
        chart = libraryChart(source);
        blocks = chart.blocks;
        backing.open(chart, item);
        paint();
        return;
      }
      const data = new Uint8Array(await ask("studyFile", item.path));
      if (generation !== version) return;
      if (/\.pdf$/i.test(item.path)) {
        const loading=await pdfTask(data);
        if (version!==generation) { await loading.destroy(); return; }
        task=loading;
        const doc = await task.promise;
        if (version !== generation) return;
        pdf = doc;
      } else if (/\.(txt|tab)$/i.test(item.path)) {
        lines = new TextDecoder().decode(data).split(/\r?\n/);
      } else {
        if (/\.(musicxml|xml)$/i.test(item.path)) chart = chordSheet(data);
        if (chart) {
          blocks = chart.blocks;
          backing.open(chart, item);
          paint();
          return;
        }
        const library = await import("./alphaTab.mjs");
        if (version !== generation) return;
        api = library;
        const score = api.importer.ScoreLoader.loadScoreFromBytes(data);
        const staves = score.tracks.flatMap(track => track.staves.filter(s => s.tuning.length));
        if (!staves.length) throw Error("文件没有可用的弦乐音轨。纯和弦谱请导出为未压缩的 MusicXML。");
        staves.forEach((s, i) => tracks.add(new Option(s.track.name || "Track " + (i + 1), String(i))));
        tracks.hidden = staves.length === 1;
        tracks.selectedIndex = Math.min(item.track || 0, staves.length - 1);
        const harmony=/\.(musicxml|xml)$/i.test(item.path) ? chordSheet(data,true) : undefined;
        function loadTrack() {
          staff = staves[tracks.selectedIndex];
          chart = guitarChart(staff,item.name,harmony);
          if (chart) {
            blocks=chart.blocks;
            backing.open(chart,item);
          } else blocks=tabBars(staff);
        }
        tracks.onchange = () => {
          backing.hush(item.path);
          backing.close();
          item.track = tracks.selectedIndex;
          loadTrack();
          turn(1);
        };
        loadTrack();
      }
      paint();
    } catch (error) { fail(error, version); }
  }
  function turn(page) {
    if (!item || !(pdf || lines || blocks)) return;
    item.page = page;
    item.rect = item.bar = item.to = null;
    item.scroll = 0;
    paint();
  }
  function paint() {
    if (!item || !(pdf || lines || blocks)) return;
    const version = ++generation;
    painting?.cancel();
    // 同一页只是换宽度或缩放时，旧画面、文字和选区照常可用
    if (!pdf || shown !== item.page) {
      selectedText = "";
      text = "";
      canvas = shown = null;
    }
    $("pager").hidden = !!chart;
    $("readerChart").hidden = !pdf;
    const perPage = chart ? blocks.length : PAGE_BARS;
    const count = pdf?.numPages ?? Math.max(1, Math.ceil(blocks ? blocks.length / perPage : lines.length / 60));
    const page = item.page = Math.max(1, Math.min(item.page || 1, count));
    const zoom = item.zoom ||= 1;
    $("prevPage").disabled = page === 1;
    $("nextPage").disabled = page === count;
    $("pageCount").textContent = page + " / " + count;
    $("zoomLevel").textContent = Math.round(zoom * 100) + "%";
    if (pdf) return void drawPDF(page, version).catch(error => fail(error, version));
    paper.replaceChildren();
    const sheet = el("div", "text-sheet");
    sheet.style.fontSize = 15 * zoom + "px";
    paper.append(sheet);
    if (lines) {
      text = lines.slice((page - 1) * 60, page * 60).join("\n");
      sheet.append(el("pre", null, text));
      sheet.onpointerup = () => {
        const selection = getSelection();
        selectedText = sheet.contains(selection?.anchorNode) ? selection.toString() : "";
        changed();
      };
      changed();
    } else {
      if (chart) {
        // 整首歌一页，字号跟着宽度走；放大后左右滚动
        sheet.style.width = zoom * 100 + "%";
        backing.draw(sheet);
        text = backing.text(1, blocks.length);
        changed();
        paper.scrollTop = item.scroll || 0;
        return;
      }
      sheet.classList.add("string-sheet");
      const start = (page - 1) * perPage;
      const list = blocks.slice(start, start + perPage);
      text = list.map((b, i) => "Bar " + (start+i+1) + "\n" + b.tab).join("\n\n");
      try {
        const bind = (button, n) => {
          button.setAttribute("aria-pressed", item.bar === n);
          button.onclick = () => {
            sheet.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
            item.bar = item.bar === n ? null : n;
            button.setAttribute("aria-pressed", item.bar === n);
            changed();
          };
        };
        engrave(api, staff, sheet, start, list.length, zoom, bind);
        changed();
      } catch (error) { fail(error, version); }
    }
    paper.scrollTop = item.scroll || 0;
  }
  const fitted = () => Math.max(1, paper.clientWidth - 28) * item.zoom;
  /** 把现有画面直接拉到当前宽度，阅读位置跟着走 */
  function fit() {
    const image = paper.querySelector(".pdf-surface canvas");
    if (!image || !unit) return;
    const before = parseFloat(image.style.width), next = fitted();
    image.style.width = next + "px";
    image.style.height = next * unit.height / unit.width + "px";
    if (before && before !== next) item.scroll = paper.scrollTop = paper.scrollTop * next / before;
  }
  async function drawPDF(number, version) {
    const page = await pdf.getPage(number);
    if (version !== generation) return;
    unit = page.getViewport({ scale: 1 });
    const again = shown === number;
    if (again) fit();
    const scale = fitted() / unit.width;
    const ratio = Math.min(devicePixelRatio, 2, 4096 / (Math.max(unit.width, unit.height) * scale));
    const viewport = page.getViewport({ scale: scale * ratio });
    const surface = el("div", "pdf-surface"), image = el("canvas"), box = el("div", "pdf-box");
    image.width = viewport.width;
    image.height = viewport.height;
    box.hidden = true;
    surface.append(image, box);
    // 先在后台画好再换上去：旧画面一直留着，不会空一下
    const render = painting = page.render({ canvas: image, viewport });
    await render.promise;
    if (generation !== version) return;
    if (!paper.querySelector(".pdf-surface")) surface.classList.add("fresh");
    canvas = image;
    shown = number;
    const left = again ? paper.scrollLeft : 0;
    paper.replaceChildren(surface);
    fit();
    paper.scrollTop = item.scroll || 0;
    paper.scrollLeft = left;
    const point = e => {
      const r = image.getBoundingClientRect(), clamp = n => Math.min(1, Math.max(0, n));
      return [clamp((e.clientX-r.x)/r.width), clamp((e.clientY-r.y)/r.height)];
    };
    const display = rect => {
      box.hidden = !rect;
      if (rect) ["left","top","width","height"].forEach((k, i) => box.style[k] = rect[i] * 100 + "%");
    };
    display(item.rect);
    if (!again && item.rect && !item.scroll) box.scrollIntoView({block:"center"});
    let start;
    image.onpointerdown = e => {
      if (e.button) return;
      image.setPointerCapture(e.pointerId);
      start = point(e);
    };
    image.onpointermove = e => {
      if (!start) return;
      const [x, y] = point(e), [a, b] = start;
      item.rect = [Math.min(x,a), Math.min(y,b), Math.abs(x-a), Math.abs(y-b)];
      display(item.rect);
    };
    image.onpointerup = e => {
      if (!start) return;
      image.onpointermove(e);
      start = null;
      if (item.rect[2] * image.width < 8 || item.rect[3] * image.height < 8) item.rect = null;
      display(item.rect);
      changed();
    };
    image.onpointercancel = () => { start = null; item.rect = null; display(null); changed(); };
    if (again) return;
    changed();
    const content = await page.getTextContent();
    if (generation === version) text = content.items.map(x => x.str).join(" ");
  }
  function context(whole = false) {
    if (!item || (!text && !canvas)) return null;
    if (whole && pdf && !item.rect) {
      const doc = pdf, name = item.name, number = item.page;
      return { label:name, pages:(limit, question) => documentPages(doc, name, number, limit, question) };
    }
    const first = chart ? backing.selectedBar() : item.bar;
    const label = first ? "第 " + first + (item.to ? "–" + item.to : "") + " 小节" : chart ? "全曲" : "第 " + item.page + " 页" + (item.rect ? "选区" : "");
    const excerpt = chart ? (whole && !first ? undefined : backing.text(first || 1, item.to || first || blocks.length, whole)) : first ? blocks[first-1].tab : item.rect ? "" : selectedText || text;
    const track = chart ? "和弦谱" : blocks && tracks.selectedOptions[0]?.text;
    const result = { ...(chart && whole && {chart:{...backing.about(),totalBars:blocks.length}}), label:item.name, kind:chart ? "chart" : "file", range:chart ? (first ? label : undefined) : [track,label,selectedText && "选中内容"].filter(Boolean).join(" · "), text: excerpt?.slice(0, 6000) };
    if (canvas && !(chart && whole)) {
      const [x,y,w,h] = item.rect || [0,0,1,1];
      const width = canvas.width*w, height = canvas.height*h, factor = Math.min(1, 1800 / Math.max(width,height));
      const crop = el("canvas");
      crop.width = Math.max(1, width*factor);
      crop.height = Math.max(1, height*factor);
      crop.getContext("2d").drawImage(canvas, canvas.width*x, canvas.height*y, width,height,0,0,crop.width,crop.height);
      result.image = crop;
    }
    return result;
  }
  $("prevPage").onclick = () => turn(item.page-1);
  $("nextPage").onclick = () => turn(item.page+1);
  for (const [id, delta] of [["zoomOut",-.2],["zoomIn",.2],["zoomLevel",0]]) $(id).onclick = () => {
    if (!item || !(pdf || lines || blocks)) return;
    const previous = item.zoom || 1;
    item.zoom = delta ? Math.min(3, Math.max(.5, Math.round((previous+delta)*10)/10)) : 1;
    if (item.zoom === previous) return;
    paint();
  };
  // 触控板捏合，或按住 ⌘/Ctrl 滚滚轮：以指针为中心缩放。先拉伸现有画面，停下来再重画清楚
  let settle;
  paper.addEventListener("wheel", e => {
    if (!(e.ctrlKey || e.metaKey) || !item || !(pdf || lines || blocks)) return;
    e.preventDefault();
    const sheet = paper.firstElementChild, before = item.zoom || 1;
    if (!sheet || (pdf && !shown)) return;
    const move = Math.max(-60, Math.min(60, e.deltaY * (e.deltaMode ? 16 : 1)));
    item.zoom = Math.min(3, Math.max(.5, before * Math.exp(-move * (Math.abs(move) < 30 ? .01 : .0025))));
    if (Math.abs(item.zoom - 1) < .015 && before !== 1) item.zoom = 1;
    if (item.zoom === before) return;
    const was = sheet.getBoundingClientRect(), x = (e.clientX - was.left) / was.width, y = (e.clientY - was.top) / was.height;
    if (pdf) fit(); else if (chart) sheet.style.width = item.zoom * 100 + "%"; else sheet.style.fontSize = 15 * item.zoom + "px";
    const now = sheet.getBoundingClientRect();
    paper.scrollLeft += now.left + x * now.width - e.clientX;
    paper.scrollTop += now.top + y * now.height - e.clientY;
    item.scroll = paper.scrollTop;
    $("zoomLevel").textContent = Math.round(item.zoom * 100) + "%";
    clearTimeout(settle);
    if (!chart) settle = setTimeout(() => { if (pdf || lines || (blocks && !chart)) paint(); }, 180);
  }, { passive:false });
  $("readerAsk").onclick = focusChat;
  paper.onscroll = () => { if (item) item.scroll = paper.scrollTop; };
  let timer, width;
  new ResizeObserver(() => {
    if (width === paper.clientWidth) return;
    width = paper.clientWidth;
    clearTimeout(timer);
    if (width && pdf && shown) requestAnimationFrame(fit);
    if (width && (pdf || (blocks && !chart))) timer = setTimeout(() => { if (pdf || (blocks && !chart)) paint(); }, 160);
  }).observe(paper);
  function locate(token) {
    const [page, bar, track, ...rect] = token.split(",").map(Number);
    if (!item || ![page, bar, track].every(n => Number.isSafeInteger(n) && n >= 0)) return;
    if (blocks && track < tracks.length && track !== tracks.selectedIndex) {
      tracks.selectedIndex = track;
      tracks.onchange();
    }
    item.bar = blocks?.[bar-1] ? bar : null;
    item.to = null;
    item.page = page;
    item.rect = pdf && rect.length === 4 && rect.every(n => n >= 0 && n <= 1) ? rect : null;
    item.scroll = 0;
    paint();
    paper.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"center"});
    changed();
  }
  async function inspect(action,args) {
    if (!item) throw Error("请先在当前会话打开谱面");
    if (action==="document") {
      if (!pdf) throw Error("请打开 PDF");
      const doc=pdf, source=item.name;
      const result=await inspectPdf(doc,args.action==="view" && args.page==null ? {...args,page:item.page} : args);
      if (doc!==pdf) throw Error("资料已切换");
      return {source,...result};
    }
    if (action==="arrangement") {
      if (!chart) throw Error("编配需要打开 iReal 或 MusicXML 和弦谱");
      return backing.arrangement(args);
    }
    if (action==="practice") {
      if (args.track!==undefined) {
        if (!tracks.options[args.track-1]) throw Error("请从已有音轨中选择");
        if (tracks.selectedIndex!==args.track-1) {
          tracks.selectedIndex=args.track-1;
          tracks.onchange();
        }
      }
      if (!chart) throw Error(staff ? "此音轨仅支持读谱，请选择标准调弦的六弦吉他音轨" : "请先打开和弦谱或吉他谱");
      return backing.prepare(args);
    }
    if (action==="write") {
      if (!chart) throw Error("写谱需要打开本机 iReal Pro 或带和弦的 MusicXML；视频扒出来的谱用 song_edit");
      return backing.write(args);
    }
    const {page=item.page,from,to}=args;
    const source=item.name;
    if (!Number.isInteger(page) || page<1) throw Error("无效页码");
    if (blocks) {
      const trackInfo=staff ? {tracks:[...tracks.options].map(o=>o.text),track:tracks.selectedIndex+1,kind:chart?"tab":"notation"} : {};
      if (staff && !chart && args.detail==="overview") return {source,...trackInfo,totalBars:blocks.length};
      if (chart && args.detail==="overview") {
        const tabVisible = !$("chartTab").hidden;
        const render = {
          view:tabVisible ? "tab" : "chart",
          chartBars:paper.querySelectorAll(".lead-bar").length,
          ...(tabVisible && {tabLines:$("chartNotes").querySelectorAll("svg.line").length,
            renderedNotes:$("chartNotes").querySelectorAll("[data-note]").length})
        };
        return {source,...trackInfo,render,file:item.path?.split(/[\\/]/).at(-1),...backing.about(),totalBars:blocks.length};
      }
      const size=PAGE_BARS;
      const first=from ?? (args.page ? undefined : item.bar) ?? (page-1)*size+1;
      const last=to ?? (chart && !from && item.to ? Math.min(item.to,first+15) : Math.min(first+15,blocks.length));
      if (![first,last].every(Number.isInteger) || first<1 || last<first || last>blocks.length || last-first>=16)
        throw Error("请指定有效的 1–16 个小节，共 "+blocks.length+" 小节");
      if (chart) return {source,...backing.about(),totalBars:blocks.length,selected:item.bar ? {from:item.bar,to:item.to || item.bar} : null,
        bars:Array.from({length:last-first+1},(_,i)=>backing.describe(first+i,args.detail))};
      return {source,totalBars:blocks.length,selected:item.bar,bars:blocks.slice(first-1,last).map((b,i)=>({bar:first+i,text:b.tab.slice(0,600)}))};
    }
    if (from || to) throw Error("PDF 和文本请按页码读取");
    if (pdf && page<=pdf.numPages) {
      const doc=pdf;
      const content=await (await doc.getPage(page)).getTextContent();
      if (doc!==pdf) throw Error("资料已切换");
      const excerpt=content.items.map(i=>i.str).join(" ").trim().slice(0,7800);
      return {source,page,pages:doc.numPages,excerpt,notice:excerpt?"仅文字层，音符请用 document_read view 核对原页":"无文字层，请查看对应页图片或请用户框选后提问"};
    }
    if (lines && page<=Math.ceil(lines.length/60)) return {source,page,excerpt:lines.slice((page-1)*60,page*60).join("\n").slice(0,7800)};
    throw Error("页码超出范围或文档尚未加载");
  }
  // 附件先发连续的前几页，模型可在创建曲谱前按需读取余页。
  $("readerChart").onclick = () => { if (pdf) send(pdf.numPages > 4 ? "把整份 PDF 做成能播放的和弦谱。先看第 1 页、第 2 页、第 3 页、第 4 页，再按顺序读取余页。" : "把这份谱做成能播放的和弦谱。"); };
  return { open, hush:backing.hush, context, locate, inspect, chart:() => chart && item && { title:chart.title || item.name, composer:chart.composer, key:chart.key, blocks:chart.blocks, range:item.bar ? { from:item.bar, to:item.to || item.bar } : null } };
}
