import { bindTuner } from "./tuner.js";

export function bindMusicTools({ $, el, ask, songs, bring, toast }) {
  const tuner = bindTuner($, el);
  const dialog = $("irealDialog"), key = $("irealKey"), query = $("irealQuery"), error = $("irealError");
  for (const name of "C Db D Eb E F Gb G Ab A Bb B A- Bb- B- C- C#- D- Eb- E- F- F#- G- G#-".split(" ")) {
    key.add(new Option(name.replace("-", "m"),name));
  }
  const playlist = $("irealPlaylist"), results = $("irealResults"), count = $("irealCount");
  let stayInChat = false;
  let selection, catalog = [], revision = 0;
  const normalize = s => s.normalize("NFKD").replace(/\p{M}/gu,"").toLowerCase();
  function filter() {
    const words = normalize(query.value).trim().split(/\s+/);
    const matches = catalog.filter(s => (playlist.value ? s.playlist === playlist.value : !(s.copyNumber > 1)) &&
      words.every(word => s.search.includes(word)));
    count.textContent = matches.length + " 首";
    results.replaceChildren();
    const more = el("button", "ireal-more", "显示更多");
    let offset = 0;
    function batch() {
      more.remove();
      for (const s of matches.slice(offset, offset+60)) {
        const b = el("button","ireal-row"), label = el("span");
        label.append(el("b",null,s.title), el("small",null,[s.composer,s.style].filter(Boolean).join(" · ")));
        b.append(label,el("span","ireal-key",s.key?.replace(/-$/,"m")));
        b.onclick = () => {
          dialog.close();
          // Keep a stable reference. Only the selected chart is read, on opening its tab.
          const file = {name:s.title || "iReal Pro", path:"ireal:" + s.id};
          if (stayInChat) songs.workspace.documentTab(file);
          else void songs.workspace.openDoc(file);
        };
        results.append(b);
      }
      offset += 60;
      if (offset < matches.length) results.append(more);
    }
    more.onclick = batch;
    batch();
    if (!matches.length) results.append(el("p",null,query.value ? "没有匹配的曲目" : "这里还没有曲目"));
    results.scrollTop = 0;
    return {count:matches.length,matches:matches.slice(0,8).map(({title,composer,key,style})=>({title,composer,key,style}))};
  }
  async function refresh() {
    const run = ++revision;
    catalog = [];
    results.replaceChildren();
    count.textContent = "正在读取…";
    try {
      const data = await ask("iRealLibrary");
      if (run !== revision || !dialog.open) return;
      catalog = data.map(s => ({...s, search:normalize([s.title,s.composer].join(" "))}));
      const lists = [...new Set(catalog.map(s => s.playlist).filter(Boolean))].sort();
      const previous = playlist.value;
      playlist.replaceChildren(new Option("全部曲目",""), ...lists.map(name => new Option(name,name)));
      if (lists.includes(previous)) playlist.value = previous;
      return filter();
    } catch(e) {
      if (run !== revision) return;
      count.textContent = "曲库不可用";
      results.replaceChildren(el("p",null,e.message));
    }
  }
  query.oninput = playlist.onchange = () => { if (catalog.length) filter(); };
  $("irealRefresh").onclick = refresh;
  dialog.onclose = () => { revision++; catalog = []; results.replaceChildren(); };
  async function open(search) {
    const { song, bars } = songs.currentScore();
    const active = songs.workspace.active();
    const title = song?.title || (active?.path?.startsWith("ireal:") ? active.name : active?.name.replace(/\.[^.]+$/,""));
    stayInChat = typeof search==="string";
    query.value = stayInChat ? search : "";
    if (query.value) playlist.value="";
    query.placeholder = title ? "搜索曲库，或查找「" + title + "」" : "搜索曲名或作曲者";
    query.required = !title;
    query.dataset.title = title?.slice(0,256) || "";
    error.hidden = true;
    selection = undefined;
    const sheet = !song && !active?.path?.startsWith("ireal:") && songs.workspace.chart();
    $("irealExport").hidden = !song?.score?.chords.length && !sheet;
    if (sheet) {
      const { range, key:written, ...rest } = sheet;
      key.value = (written || "").replace(/m$/,"-");
      if (key.selectedIndex < 0) key.value = "";
      selection = {sheet:rest, range};
      $("irealSelection").textContent = title + " · " + (range ? "第 " + range.from + "–" + range.to + " 小节" : "整首 " + rest.blocks.length + " 小节");
    } else
    if (!$("irealExport").hidden) {
      const score = song.score;
      key.value = (score.key || "").trim().replace("♯","#").replace("♭","b").replace(/ *(minor|min|m)$/,"-").replace(/ *(major|maj)$/,"");
      if (!key.value) key.value = "";
      selection = {id:song.id, range:bars && {...bars}};
      const scope = bars ? "第 " + bars.from + "–" + bars.to + " 小节" : "整首（最多 48 小节）";
      $("irealSelection").textContent = title + " · " + scope + " · 请先核对自动识别的和弦与调号。";
    }
    dialog.showModal();
    query.select();
    const result = await refresh();
    if (stayInChat && !result?.count && dialog.open && query.value===search) dialog.close();
    return result;
  }
  async function send(action, data) {
    error.hidden = true;
    try {
      await ask("iReal",action,data);
      dialog.close();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
    }
  }
  $("irealSearch").onsubmit = e => { e.preventDefault(); void send("search",query.value.trim() || query.dataset.title); };
  $("irealSend").onclick = () => {
    if (key.reportValidity()) void send("chart", {...selection, key:key.value, style:$("irealStyle").value});
  };
  $("irealImport").onclick = async () => {
    try {
      const paths = await ask("chooseStudy",true);
      if (paths.length) { dialog.close(); await bring(paths); }
    } catch(e) { if (dialog.open) { error.hidden=false; error.textContent=e.message; } else toast(e.message); }
  };
  for (const d of [dialog,$("tunerDialog")]) {
    d.querySelector("[data-close]").onclick = () => d.close();
    d.onkeydown = e => { e.stopPropagation(); };
  }
  for (const b of document.querySelectorAll("[data-tool]")) b.onclick = b.dataset.tool === "tuner" ? tuner : open;
  return open;
}
