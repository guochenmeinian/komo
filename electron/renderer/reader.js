import { engrave } from "./engrave.js";
const PAGE_BARS = 18;
// Only the visible page is painted. Keep the page, selection and zoom on the tab.
export const readable = path => /\.(pdf|txt|tab|gp[3-8]?|gpx|musicxml|mxl)$/i.test(path);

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

export function createReader({ $, el, ask, changed, focusChat }) {
  const paper = $("paper"), tracks = $("trackSelect");
  let selectedText = "";
  let api, staff, item, pdf, task, painting, generation = 0, lines, blocks, text, canvas;
  function hint(value) {
    $("readHint").textContent = value;
    changed();
  }
  function release() {
    ++generation;
    clearTimeout(timer);
    $("logStudy").disabled = true;
    selectedText = "";
    painting?.cancel();
    task?.destroy().catch(() => {});
    staff = painting = task = pdf = lines = blocks = item = canvas = null;
    text = "";
    paper.replaceChildren();
    tracks.onchange = null;
    tracks.replaceChildren();
    tracks.hidden = true;
  }
  function fail(error, version) {
    if (version !== generation) return;
    $("logStudy").disabled = true;
    text = "";
    paper.replaceChildren(el("p", "read-error", error.message || "无法打开文件"));
    hint("可切换标签或重新选择文件");
  }
  async function open(next) {
    release();
    window.komo.reading(!!next);
    if (!next) return;
    item = next;
    const version = generation;
    $("pageCount").textContent = "…";
    $("readHint").textContent = "正在读取…";
    try {
      const data = new Uint8Array(await ask("studyFile", item.path));
      if (generation !== version) return;
      if (/\.pdf$/i.test(item.path)) {
        const api = await import("./pdf.mjs");
        if (generation !== version) return;
        api.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.mjs", import.meta.url).href;
        task = api.getDocument({ data, isEvalSupported: false, useSystemFonts: true, useWasm: false, enableXfa: false });
        const doc = await task.promise;
        if (version !== generation) return;
        pdf = doc;
      } else if (/\.(txt|tab)$/i.test(item.path)) {
        lines = new TextDecoder().decode(data).split(/\r?\n/);
      } else {
        const library = await import("./alphaTab.mjs");
        if (version !== generation) return;
        api = library;
        const score = api.importer.ScoreLoader.loadScoreFromBytes(data);
        const staves = score.tracks.flatMap(track => track.staves.filter(s => s.tuning.length));
        if (!staves.length) throw Error("文件没有可用的弦乐音轨。");
        staves.forEach((s, i) => tracks.add(new Option(s.track.name || "Track " + (i + 1), String(i))));
        tracks.hidden = staves.length === 1;
        tracks.selectedIndex = Math.min(item.track || 0, staves.length - 1);
        tracks.onchange = () => {
          item.track = tracks.selectedIndex;
          staff = staves[item.track];
          blocks = tabBars(staff);
          turn(1);
        };
        staff = staves[tracks.selectedIndex];
        blocks = tabBars(staff);
      }
      paint();
    } catch (error) { fail(error, version); }
  }
  function turn(page) {
    if (!item || !(pdf || lines || blocks)) return;
    item.page = page;
    item.rect = item.bar = null;
    item.scroll = 0;
    paint();
  }
  function paint() {
    if (!item || !(pdf || lines || blocks)) return;
    const version = ++generation;
    $("logStudy").disabled = true;
    selectedText = "";
    painting?.cancel();
    text = "";
    canvas = null;
    const count = pdf?.numPages ?? Math.max(1, Math.ceil(blocks ? blocks.length / PAGE_BARS : lines.length / 60));
    const page = item.page = Math.max(1, Math.min(item.page || 1, count));
    const zoom = item.zoom ||= 1;
    $("prevPage").disabled = page === 1;
    $("nextPage").disabled = page === count;
    $("pageCount").textContent = page + " / " + count;
    $("zoomLevel").textContent = Math.round(zoom * 100) + "%";
    paper.replaceChildren();
    if (pdf) return void drawPDF(page, version).catch(error => fail(error, version));
    const sheet = el("div", "text-sheet");
    sheet.style.fontSize = 15 * zoom + "px";
    paper.append(sheet);
    if (lines) {
      text = lines.slice((page - 1) * 60, page * 60).join("\n");
      sheet.append(el("pre", null, text));
      sheet.onpointerup = () => {
        const selection = getSelection();
        selectedText = sheet.contains(selection?.anchorNode) ? selection.toString() : "";
        hint(selectedText ? "已选中 " + selectedText.length + " 个字符，单击正文取消" : "选中文字后点「问 Komo」");
      };
      hint("选中文字后点「问 Komo」");
    } else {
      sheet.classList.add("string-sheet");
      const start = (page - 1) * PAGE_BARS;
      const list = blocks.slice(start, start + PAGE_BARS);
      text = list.map((b, i) => "Bar " + (start+i+1) + "\n" + b.tab).join("\n\n");
      try {
        engrave(api, staff, sheet, start, list.length, zoom, (button, n) => {
          button.setAttribute("aria-pressed", item.bar === n);
          button.onclick = () => {
            sheet.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
            item.bar = item.bar === n ? null : n;
            button.setAttribute("aria-pressed", item.bar === n);
            changed();
          };
        });
        hint("点选小节，向 Komo 提问 · alphaTab.net");
      } catch (error) { fail(error, version); }
    }
    $("logStudy").disabled = !text.trim();
    paper.scrollTop = item.scroll || 0;
  }
  async function drawPDF(number, version) {
    const page = await pdf.getPage(number);
    if (version !== generation) return;
    const unit = page.getViewport({ scale: 1 });
    const scale = Math.max(1, paper.clientWidth - 28) * item.zoom / unit.width;
    const ratio = Math.min(devicePixelRatio, 2, 4096 / (Math.max(unit.width, unit.height) * scale));
    const viewport = page.getViewport({ scale: scale * ratio });
    const surface = el("div", "pdf-surface"), image = el("canvas"), box = el("div", "pdf-box");
    image.width = viewport.width;
    image.height = viewport.height;
    image.style.width = viewport.width / ratio + "px";
    image.style.height = viewport.height / ratio + "px";
    box.hidden = true;
    surface.append(image, box);
    paper.replaceChildren(surface);
    paper.scrollTop = item.scroll || 0;
    const render = painting = page.render({ canvas: image, viewport });
    await render.promise;
    if (generation !== version) return;
    canvas = image;
    $("logStudy").disabled = false;
    const point = e => {
      const r = image.getBoundingClientRect(), clamp = n => Math.min(1, Math.max(0, n));
      return [clamp((e.clientX-r.x)/r.width), clamp((e.clientY-r.y)/r.height)];
    };
    const display = rect => {
      box.hidden = !rect;
      if (rect) ["left","top","width","height"].forEach((k, i) => box.style[k] = rect[i] * 100 + "%");
    };
    display(item.rect);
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
    hint(pdf.numPages > 4 ? "每次最多附 4 页，可指定页码或框选局部" : "默认引用当前 PDF · 拖动框选局部，单击清除");
    const content = await page.getTextContent();
    if (generation === version) text = content.items.map(x => x.str).join(" ");
  }
  // Render at send time. Keep the on-screen canvas and scroll position intact.
  async function documentPages(doc, name, current, limit, question) {
    const numbers = new Set();
    const add = n => { if (n > 0 && n <= doc.numPages && numbers.size < limit) numbers.add(n); };
    for (const match of question.matchAll(/(?:第\s*(\d+)\s*页|\bpage\s*(\d+))/gi)) add(Number(match[1] || match[2]));
    add(current);
    add(1);
    add(doc.numPages);
    for (let n = 2; n <= doc.numPages && numbers.size < limit; n++) add(n);
    const parts = [];
    const all = numbers.size === doc.numPages;
    for (const n of [...numbers].sort((a,b) => a-b)) {
      const page = await doc.getPage(n);
      const unit = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:1800 / Math.max(unit.width,unit.height)});
      const image = el("canvas");
      image.width = Math.ceil(viewport.width);
      image.height = Math.ceil(viewport.height);
      await page.render({canvas:image, viewport}).promise;
      const content = await page.getTextContent();
      parts.push({label:name, image, text:"第 " + n + " 页 / 共 " + doc.numPages + " 页" +
        (n === current ? "（当前阅读页）" : "") + (all ? "" : "（仅附部分页面）") + "\n" + content.items.map(x => x.str).join(" ").slice(0,5000)});
    }
    return parts;
  }
  function context(whole = false) {
    if (!item || (!text && !canvas)) return null;
    if (whole && pdf && !item.rect) {
      const doc = pdf, name = item.name, number = item.page;
      return { label:name, pages:(limit, question) => documentPages(doc, name, number, limit, question) };
    }
    const label = item.bar ? "第 " + item.bar + " 小节" : "第 " + item.page + " 页" + (item.rect ? "选区" : "");
    const excerpt = item.bar ? blocks[item.bar-1].tab : item.rect ? "" : selectedText || text;
    const track = blocks && tracks.selectedOptions[0]?.text;
    const result = { label: [item.name, track, label, selectedText && "选中内容"].filter(Boolean).join(" · "), text: excerpt.slice(0, 6000) };
    if (canvas) {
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
    if (pdf) item.scroll = paper.scrollTop * item.zoom / previous;
    paint();
  };
  $("readerAsk").onclick = focusChat;
  paper.onscroll = () => { if (item) item.scroll = paper.scrollTop; };
  let timer, width;
  new ResizeObserver(() => {
    if (width === paper.clientWidth) return;
    width = paper.clientWidth;
    clearTimeout(timer);
    if (width && (pdf || blocks)) timer = setTimeout(() => { if (pdf || blocks) paint(); }, 120);
  }).observe(paper);
  return { open, context };
}
