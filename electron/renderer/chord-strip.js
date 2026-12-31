// 现在的和弦和后面几个，两种谱共用：上面和弦名，下面级数。往前走一个时整排滑过去，不闪。
import { pretty } from "./chart-view.js";
import { move } from "./motion.js";

/** show(list, on)：list 是 [{ key, name, degree }]，key 相同就是同一个和弦；on 为假时第一个还没弹到 */
export function createStrip(host, el, audition) {
  let drawn = "", cells = new Map(), last;
  host.classList.add("chord-strip");
  /** 每个和弦至少留 60px，窄栏少显示几个，不把和弦名截断 */
  const room = () => host.clientWidth ? Math.max(2, Math.floor(host.clientWidth / 60)) : Infinity;
  const strip = {
    show(list, on = true, count = list.length) {
      last = [list, on, count];
      count = Math.min(count, room());
      list = list.slice(0, count);
      const state = JSON.stringify([list, on, count]);
      if (state === drawn) return;
      drawn = state;
      host.style.setProperty("--count", count);
      const before = new Map([...cells].map(([key, c]) => [key, c.getBoundingClientRect()])), next = new Map();
      list.forEach(({ key, name, degree }, i) => {
        const cell = cells.get(key) ?? el(audition ? "button" : "span");
        if (cell.dataset.text !== name + "|" + degree) {
          cell.dataset.text = name + "|" + degree;
          cell.title = pretty(name);
          cell.replaceChildren(el("strong", null, pretty(name)), el("small", null, degree ?? ""));
        }
        if (audition) {
          cell.type = "button";
          cell.title = "试听 " + pretty(name);
          cell.onclick = () => {
            if (!audition(list[i])) return;
            for (const other of cells.values()) other.classList.toggle("on", other === cell);
            drawn = ""; // 下次刷新恢复真实播放位置
          };
        }
        cell.classList.toggle("on", on && !i);
        next.set(key, cell);
      });
      cells = next;
      host.replaceChildren(...next.values());
      // 只在往前走一两个时滑；跳转直接换
      const first = before.get(list[0]?.key);
      if (!first || !before.size) return;
      for (const [key, cell] of next) {
        const old = before.get(key), at = cell.getBoundingClientRect();
        if (!old) move(cell, [{ opacity:0, transform:"translateX(24px)" }, { opacity:1, transform:"none" }]);
        else if (Math.abs(old.left - at.left) > 1) move(cell, [{ transform:`translateX(${old.left - at.left}px)` }, { transform:"none" }]);
      }
    },
    clear() { drawn = ""; last = undefined; cells = new Map(); host.replaceChildren(); },
  };
  new ResizeObserver(() => { if (last) strip.show(...last); }).observe(host);
  return strip;
}
