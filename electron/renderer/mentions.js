// A native popover avoids clipping by the dock and never takes focus from the editor.
/** choices() 的每一项：{ group, title, sub, mark, always, aside: { label, icon, run } }。pick 决定选中后做什么 */
export function mentions(input, choices, pick) {
  const menu = document.createElement("div");
  menu.id = "mentions";
  menu.popover = "manual";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "引用资料和笔记");
  document.body.append(menu);
  input.setAttribute("aria-controls", menu.id);
  let items = [], rows = [], index = 0, start, end;
  const make = (tag, name, text) => { const node = document.createElement(tag); node.className = name; if (text) node.textContent = text; return node; };
  function hide() {
    menu.hidePopover();
    input.removeAttribute("aria-activedescendant");
    items = [];
  }
  function take() {
    input.setRangeText("", start, end, "end");
    hide();
    input.dispatchEvent(new Event("input"));
  }
  function choose(i) { if (items[i] && pick(items[i])) take(); }
  function focus(i) {
    index = (i + items.length) % items.length;
    rows.forEach((row,n) => row.setAttribute("aria-selected", n === index));
    rows[index].scrollIntoView({block:"nearest"});
    input.setAttribute("aria-activedescendant", rows[index].id);
  }
  function update() {
    end = input.selectionStart;
    const match = input.value.slice(0,end).match(/(?:^|[^a-zA-Z0-9._%+-])[@＠]([^@＠\s]*)$/);
    if (!match || end !== input.selectionEnd) return hide();
    start = end - match[1].length - 1;
    const q = match[1].toLowerCase(), used = new Map();
    // 每组限量，几千篇笔记不会把资料挤没
    items = choices().filter(x => {
      if (x.always) return !q;
      if (!(x.title + " " + (x.sub ?? "")).toLowerCase().includes(q)) return false;
      const n = (used.get(x.group) ?? 0) + 1;
      used.set(x.group, n);
      return n <= (q ? 20 : 8);
    });
    if (!items.length) {
      if (!q) return hide();
      menu.replaceChildren(make("div", "mention-none", "没有匹配的资料或笔记"));
    }
    let group;
    rows = items.map((item,i) => {
      const row = make("div", "mention");
      row.id = "mention-" + i;
      row.setAttribute("role","option");
      if (item.mark) row.append(item.mark);
      row.append(make("span", "mention-name", item.title));
      if (item.sub) row.append(make("small", "", item.sub));
      if (item.aside) {
        const extra = make("button", "mention-aside");
        extra.type = "button";
        extra.title = item.aside.label;
        extra.setAttribute("aria-label", item.aside.label);
        extra.append(item.aside.icon);
        extra.onclick = event => { event.stopPropagation(); const { run } = item.aside; take(); run(); };
        row.append(extra);
      }
      row.onpointerdown = e => e.preventDefault();
      row.onclick = () => choose(i);
      return row;
    });
    if (items.length) menu.replaceChildren(...rows.flatMap((row,i) => {
      if (items[i].group === group) return [row];
      group = items[i].group;
      return [make("div", "mention-group", group), row];
    }));
    const r = input.getBoundingClientRect();
    const above = r.top > 250;
    Object.assign(menu.style, {left:r.left+"px", width:Math.min(380,r.width)+"px",
      top:above ? "auto" : r.bottom+6+"px", bottom:above ? innerHeight-r.top+6+"px" : "auto"});
    menu.showPopover();
    if (items.length) { focus(0); menu.scrollTop = 0; }
  }
  input.addEventListener("input", e => { if (!e.isComposing) update(); });
  input.addEventListener("compositionend", update);
  input.addEventListener("blur", hide);
  input.addEventListener("click", update);
  input.addEventListener("keydown", e => {
    if (e.key === "Escape" && menu.matches(":popover-open")) { hide(); e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (!items.length || e.isComposing) return;
    if (!["ArrowUp","ArrowDown","Enter","Tab","Escape"].includes(e.key)) {
      if (["ArrowLeft","ArrowRight","Home","End"].includes(e.key)) hide();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") hide();
    else if (e.key.startsWith("Arrow")) focus(index + (e.key === "ArrowUp" ? -1 : 1));
    else choose(index);
  }, true);
  return hide;
}
