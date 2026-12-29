// 「写 solo」小面板：选风格和难度，拼成一句话发给 Komo。范围由划线或文字说。
export const SOLO_STYLES = { mine:"按我的口味", blues:"布鲁斯", soul:"R&B / Neo-soul", jazz:"爵士", smooth:"Smooth jazz", funk:"放克", rock:"摇滚", melody:"抒情旋律" };
const LEVELS = { easy:"简单", medium:"适中", hard:"有挑战" };

/** 谱上的段落：[{ name, from, to }]，开头没标记的算到第一个标记之前 */
export function sections(blocks) {
  const out = [];
  blocks.forEach((b, i) => {
    if (b.section || !out.length) out.push({ name:b.section === "In" ? "前奏" : b.section ? /^[A-Z]$/.test(b.section) ? b.section + " 段" : b.section : "开头", from:i + 1, to:i + 1 });
    else out.at(-1).to = i + 1;
  });
  return out;
}
/** range 是划线选中的小节，没有就看补充里怎么说，再没有就让 Komo 先问 */
export function request({ range, style, level, extra }) {
  const taste = style === "mine" ? "先查记忆里我喜欢的音乐风格、乐手和最近的练琴重点，照我的口味来" : "风格：" + SOLO_STYLES[style];
  const where = range && range.to > range.from ? `给我选中的第 ${range.from}–${range.to} 小节` : range ? `我点了第 ${range.from} 小节，` : "";
  return `${where}写一段 solo，写进吉他谱。${taste}。难度：${LEVELS[level]}。${extra ? "要求：" + extra + "。" : ""}${range?.to > range?.from ? "" : "没说清楚写哪几小节的话，先问我再写。"}`;
}

export function createSoloBrief({ $, el, open, send }) {
  const panel = $("soloBrief"), button = $("chartAsk");
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem("komo.solo.v1")) ?? {}; } catch { /* 用默认 */ }
  const state = { style:SOLO_STYLES[saved.style] ? saved.style : "mine", level:LEVELS[saved.level] ? saved.level : "medium" };
  function chips(host, items, current, choose) {
    host.replaceChildren(...items.map(([value, label]) => {
      const b = el("button", "", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(value === current));
      b.onclick = () => { for (const x of host.children) x.setAttribute("aria-pressed", String(x === b)); choose(value); };
      return b;
    }));
  }
  panel.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") return;
    const box = button.getBoundingClientRect();
    state.range = open();
    $("soloRange").hidden = !state.range;
    if (state.range) $("soloRange").textContent = "第 " + state.range.from + (state.range.to > state.range.from ? "–" + state.range.to : "") + " 小节";
    chips($("soloStyle"), Object.entries(SOLO_STYLES), state.style, v => { state.style = v; });
    chips($("soloLevel"), Object.entries(LEVELS), state.level, v => { state.level = v; });
    panel.style.top = box.bottom + 8 + "px";
    panel.style.left = Math.max(12, Math.min(box.left, innerWidth - 372)) + "px";
  });
  $("soloForm").onsubmit = e => {
    e.preventDefault();
    try { localStorage.setItem("komo.solo.v1", JSON.stringify({ style:state.style, level:state.level })); } catch { /* 下次用默认 */ }
    panel.hidePopover();
    const extra = $("soloExtra").value.trim();
    $("soloExtra").value = "";
    send(request({ ...state, extra }));
  };
}
