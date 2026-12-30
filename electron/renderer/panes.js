// 资料、对话、笔记三块面板的排列：顺序、宽度、拖动换位、拖到标签栏关掉。
import { move } from "./motion.js";
// 面板是否打开由各自的模块决定，这里只看页面上哪些在，再排好它们。
const KEY = "komo.panes.v1", NAMES = ["doc", "chat", "notes"];
const DEFAULTS = { chat:1, "chat+doc":[.34,.66], "chat+notes":[.57,.43], "doc+notes":[.57,.43], "chat+doc+notes":[.3,.42,.28] };

/** 存下来的顺序不完整或有别的东西时，回到资料、对话、笔记 */
export function cleanOrder(saved) {
  const known = Array.isArray(saved) ? saved.filter((n, i) => NAMES.includes(n) && saved.indexOf(n) === i) : [];
  return known.length === NAMES.length ? known : [...NAMES];
}
/** 把 name 挪到 other 的位置，中间没开着的面板跟着让位 */
export function swap(order, name, other) {
  const from = order.indexOf(name), to = order.indexOf(other), next = order.filter(n => n !== name);
  next.splice(next.indexOf(other) + (from < to ? 1 : 0), 0, name);
  return next;
}

export function createPanes({ $, el, app, close }) {
  const box = $("panes"), grips = [$("chatGrip"), $("noteGrip")];
  const nodes = { doc:[$("reader"), $("stage")], chat:[$("chat")], notes:[$("notesPane")] };
  let state = {};
  try { state = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  let order = cleanOrder(state.order), sizes = state.sizes && typeof state.sizes === "object" ? state.sizes : {};
  const save = () => localStorage.setItem(KEY, JSON.stringify({ order, sizes }));
  const open = () => order.filter(name => name === "doc" ? app.classList.contains("has-song")
    : name === "chat" ? !app.classList.contains("has-song") || !app.classList.contains("score-focus") : !$("notesPane").hidden);
  const node = name => nodes[name].find(n => !n.hidden) ?? nodes[name][0];
  const setKey = names => [...names].sort().join("+");
  function weights(names) {
    const key = setKey(names), sorted = [...names].sort(), saved = sizes[key], base = [].concat(DEFAULTS[key] ?? 1);
    return Object.fromEntries(sorted.map((name, i) => [name, saved?.[name] > 0 ? saved[name] : base[i] ?? 1]));
  }
  // 上一次排好的位置。面板开合或换位时，留下的从原处滑到新位置，变宽的部分用裁切露出来，不逐帧重排里面的内容
  let settled = new Map(), arranged;
  const record = () => { settled = new Map(open().map(name => { const n = node(name); return [name, { left:n.offsetLeft, width:n.offsetWidth }]; })); };
  function glide(names) {
    names.forEach((name, i) => {
      const pane = node(name), old = settled.get(name), left = pane.offsetLeft, width = pane.offsetWidth;
      if (pane.classList.contains("lifted")) return;
      if (!old) return move(pane, [{ opacity:0, transform:`translateX(${i ? 32 : -32}px)` }, { opacity:1, transform:"none" }]);
      if (Math.abs(old.left - left) < 1 && Math.abs(old.width - width) < 1) return;
      const cut = grow => ({ clipPath:`inset(-40px ${grow}px -40px -40px)` });
      move(pane, [{ transform:`translateX(${old.left - left}px)`, ...cut(Math.max(-40, width - old.width)) }, { transform:"none", ...cut(-40) }]);
    });
  }
  function apply() {
    const names = open(), share = weights(names), now = names.join();
    NAMES.forEach(name => { for (const n of nodes[name]) { n.classList.add("dock-pane"); n.style.order = order.indexOf(name) * 2; n.style.flexGrow = share[name] ?? 1; } });
    grips.forEach((grip, i) => {
      const left = names[i], right = names[i + 1];
      grip.classList.toggle("on", !!right);
      if (!right) return;
      grip.style.order = order.indexOf(right) * 2 - 1;
      const total = share[left] + share[right];
      grip.setAttribute("aria-valuenow", Math.round(share[left] / total * 100));
    });
    box.classList.toggle("many", names.length > 1);
    if (arranged !== undefined && arranged !== now) glide(names);
    arranged = now;
    record();
  }
  /** 分隔条只改它两边的面板 */
  function resize(i, delta) {
    const names = open(), left = names[i], right = names[i + 1];
    if (!right) return;
    const px = Object.fromEntries(names.map(name => [name, node(name).offsetWidth])), min = name => name === "notes" ? 240 : 300;
    const both = px[left] + px[right];
    px[left] = Math.max(min(left), Math.min(both - min(right), px[left] + delta));
    px[right] = both - px[left];
    const total = names.reduce((sum, name) => sum + px[name], 0);
    sizes[setKey(names)] = Object.fromEntries(names.map(name => [name, px[name] / total]));
    apply();
  }
  grips.forEach((grip, i) => {
    let at, pending;
    grip.setAttribute("aria-valuemin", 0);
    grip.setAttribute("aria-valuemax", 100);
    grip.onpointerdown = e => { if (e.button) return; e.preventDefault(); grip.setPointerCapture(e.pointerId); at = e.clientX; app.classList.add("resizing-chat"); };
    grip.onpointermove = e => {
      if (!grip.hasPointerCapture(e.pointerId)) return;
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const r = grip.getBoundingClientRect();
        resize(i, e.clientX - r.left - r.width / 2);
      });
    };
    grip.onlostpointercapture = () => { app.classList.remove("resizing-chat"); requestAnimationFrame(save); };
    grip.ondblclick = () => { delete sizes[setKey(open())]; apply(); save(); };
    grip.onkeydown = e => {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      resize(i, e.key === "ArrowLeft" ? -24 : 24);
      save();
    };
  });
  function reorder(name, other) { order = swap(order, name, other); apply(); }
  /** 把面板放到最左或最右 */
  function place(name, side) {
    order = order.filter(n => n !== name);
    if (side === "left") order.unshift(name); else order.push(name);
    apply(); save();
  }

  for (const name of NAMES) for (const pane of nodes[name]) {
    const head = pane.querySelector("header"), handle = el("button", "pane-grip");
    handle.type = "button";
    handle.title = "拖动换位置，拖到上方标签栏关掉";
    handle.setAttribute("aria-label", "移动面板，按左右方向键换位置");
    head.prepend(handle);
    let start;
    const finish = keep => {
      if (!start) return;
      const { moved, before } = start, away = pane.classList.contains("leaving");
      start = undefined;
      const held = pane.style.transform;
      pane.classList.remove("lifted", "leaving");
      pane.style.transform = "";
      if (moved && !(keep && away)) move(pane, [{ transform:held }, { transform:"none" }]);
      app.classList.remove("moving-pane");
      if (!keep) { order = before; apply(); }
      else if (moved && away) { order = before; apply(); close(name); }
      else if (moved) save();
    };
    handle.onpointerdown = e => {
      if (e.button || open().length < 2) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      start = { x:e.clientX, y:e.clientY, left:pane.offsetLeft, before:order, moved:false };
    };
    handle.onpointermove = e => {
      if (!start) return;
      const dy = e.clientY - start.y;
      if (!start.moved && Math.hypot(e.clientX - start.x, dy) < 5) return;
      start.moved = true;
      pane.classList.add("lifted");
      app.classList.add("moving-pane");
      let dx = e.clientX - start.x + start.left - pane.offsetLeft;
      const names = open(), i = names.indexOf(name), before = names[i - 1], after = names[i + 1];
      const other = after && dx > node(after).offsetWidth / 2 ? after : before && dx < -node(before).offsetWidth / 2 ? before : undefined;
      if (other) { reorder(name, other); dx = e.clientX - start.x + start.left - pane.offsetLeft; }
      pane.classList.toggle("leaving", e.clientY < box.getBoundingClientRect().top);
      pane.style.transform = `translate(${dx}px,${Math.max(-46, Math.min(60, dy))}px)`;
    };
    handle.onpointerup = () => finish(true);
    handle.onpointercancel = () => finish(false);
    handle.onlostpointercapture = () => finish(true);
    handle.onkeydown = e => {
      if (e.key === "Escape" && start) { e.preventDefault(); e.stopPropagation(); finish(false); return; }
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const names = open(), other = names[names.indexOf(name) + (e.key === "ArrowLeft" ? -1 : 1)];
      if (other) { reorder(name, other); save(); handle.focus(); }
    };
    window.addEventListener("keydown", e => { if (e.key === "Escape" && start) { e.preventDefault(); e.stopImmediatePropagation(); finish(false); } }, true);
  }
  new ResizeObserver(record).observe(box);
  const watch = new MutationObserver(apply);
  watch.observe(app, { attributes:true, attributeFilter:["class"] });
  for (const n of [$("reader"), $("stage"), $("notesPane")]) watch.observe(n, { attributes:true, attributeFilter:["hidden"] });
  apply();
  return { place, open };
}

/** 标签可以左右拖动排序，拖进下面的面板区就在那一侧打开 */
export function dragTabs({ $, strip, panes, sorted, dropped }) {
  const hint = $("dropHint");
  let from, box, home;
  const side = e => { const r = panes.getBoundingClientRect(); return e.clientX < r.left + r.width / 2 ? "left" : "right"; };
  strip.addEventListener("dragstart", e => {
    from = e.target.closest?.("[draggable=true]");
    if (!from) return;
    e.stopPropagation();
    box = from.parentElement;
    home = from.nextSibling;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/x-komo-tab", from.dataset.key || from.dataset.session);
    requestAnimationFrame(() => from?.classList.add("dragging"));
  });
  strip.addEventListener("dragover", e => {
    if (!from) return;
    e.preventDefault();
    hint.hidden = true;
    const over = [...box.children].find(n => n !== from && n.draggable && n.contains(e.target));
    if (!over) return;
    const r = over.getBoundingClientRect();
    over[e.clientX > r.left + r.width / 2 ? "after" : "before"](from);
  });
  strip.addEventListener("drop", e => { if (!from) return; e.preventDefault(); home = undefined; sorted(from, box); });
  panes.addEventListener("dragover", e => {
    if (!from) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const r = panes.getBoundingClientRect();
    hint.hidden = false;
    hint.style.cssText = `top:${r.top}px;height:${r.height - 8}px;width:${r.width / 2 - 12}px;left:${side(e) === "left" ? r.left + 4 : r.left + r.width / 2 + 4}px`;
  }, true);
  panes.addEventListener("dragleave", e => { if (!panes.contains(e.relatedTarget)) hint.hidden = true; });
  panes.addEventListener("drop", e => {
    if (!from) return;
    e.preventDefault(); e.stopPropagation();
    const tab = from, where = side(e);
    end();
    dropped(tab, where);
  }, true);
  function end() {
    hint.hidden = true;
    if (!from) return;
    from.classList.remove("dragging");
    // 没有放在标签栏里，顺序还原
    if (home !== undefined) box.insertBefore(from, home?.parentElement === box ? home : null);
    from = undefined;
  }
  strip.addEventListener("dragend", end);
}
