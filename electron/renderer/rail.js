// 对话左侧的跳转条：每条提问一根短线，悬停看这一问一答的开头，点一下跳过去。
// older() 给出还没加载到页面里的更早消息，load() 把它们都加载出来。
const clean = text => text.replace(/\s+/g, " ").trim();

/** 历史里的提问和它后面的第一段回答 */
export function questions(items) {
  const found = [];
  for (const item of items) {
    if (item.role === "user") found.push({ q:clean(item.text.split("\n\n[")[0]), a:"" });
    else if (item.role === "assistant" && found.length && !found.at(-1).a) found.at(-1).a = clean(item.text.replace(/[*#`>]/g, ""));
  }
  return found;
}

/** 离光标越近的线越长 */
export const nearness = (index, at) => at < 0 ? 0 : Math.max(0, 4 - Math.abs(index - at));

export function createRail({ $, el, scroller, log, older, load }) {
  const rail = $("rail"), card = $("railCard"), chat = $("chat");
  let ticks = [], hidden = [], rows = [], hover = -1, pending;
  const answer = row => {
    for (let node = row.nextElementSibling; node && !node.classList.contains("me"); node = node.nextElementSibling)
      if (node.classList.contains("bot")) return clean(node.querySelector(".bubble").innerText);
    return "";
  };
  const read = i => i < hidden.length ? hidden[i] : { q:clean(rows[i-hidden.length].firstSaid || ""), a:answer(rows[i-hidden.length]) };
  function place() {
    rail.style.top = scroller.offsetTop + "px";
    rail.style.height = scroller.clientHeight + "px";
    mark();
  }
  function mark() {
    const line = scroller.getBoundingClientRect().top + 90;
    let at = rows.findLastIndex(row => row.getBoundingClientRect().top <= line);
    if (at < 0) at = 0;
    ticks.forEach((tick, i) => tick.setAttribute("aria-current", i === at + hidden.length));
  }
  function show(i) {
    hover = i;
    ticks.forEach((tick, k) => { tick.dataset.near = nearness(k, i); });
    card.hidden = i < 0;
    if (i < 0) return;
    const { q, a } = read(i);
    card.replaceChildren(el("b", null, q || "（附件）"), el("p", null, a || "还没有回答"));
    const r = ticks[i].getBoundingClientRect(), host = chat.getBoundingClientRect();
    const top = r.top + r.height / 2 - host.top - 24;
    card.style.top = Math.max(6, Math.min(top, host.height - card.offsetHeight - 6)) + "px";
  }
  function jump(i) {
    // 刚把更早的消息补进来时高度大变，平滑滚动会被打断，直接跳
    const far = i < hidden.length;
    if (far) { load(); build(); }
    const row = rows[i-hidden.length];
    if (!row) return;
    scroller.scrollTo({ top:scroller.scrollTop + row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 14,
      behavior:far || matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  function build() {
    rows = [...log.querySelectorAll(".msg.me:not(.queued)")];
    hidden = questions(older());
    const count = rows.length + hidden.length;
    rail.hidden = count < 2;
    chat.classList.toggle("has-rail", count >= 2);
    if (count !== ticks.length) {
      show(-1);
      ticks = Array.from({ length:rail.hidden ? 0 : count }, (_, i) => {
        const tick = el("button");
        tick.type = "button";
        tick.setAttribute("aria-label", "跳到第 " + (i + 1) + " 个提问");
        tick.onpointerenter = tick.onfocus = () => show(i);
        tick.onblur = () => show(-1);
        tick.onclick = () => jump(i);
        return tick;
      });
      rail.replaceChildren(...ticks);
    }
    place();
  }
  const later = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(build); };
  rail.onpointerleave = () => show(-1);
  new MutationObserver(later).observe(log, { childList:true });
  new ResizeObserver(place).observe(scroller);
  scroller.addEventListener("scroll", () => { if (!rail.hidden) mark(); }, { passive:true });
  return { build:later };
}
