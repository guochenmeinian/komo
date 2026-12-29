// A native popover avoids clipping by the dock and never takes focus from the editor.
export function mentions(input, choices, pick) {
  const menu = document.createElement("div");
  menu.id = "mentions";
  menu.popover = "manual";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "引用资料和笔记");
  document.body.append(menu);
  input.setAttribute("aria-controls", menu.id);
  let items = [], index = 0, start, end;
  function hide() {
    menu.hidePopover();
    input.removeAttribute("aria-activedescendant");
    items = [];
  }
  function choose(i) {
    if (!items[i] || !pick(items[i])) return;
    input.setRangeText("", start, end, "end");
    hide();
    input.dispatchEvent(new Event("input"));
  }
  function focus(i) {
    index = (i + items.length) % items.length;
    [...menu.children].forEach((row,n) => row.setAttribute("aria-selected", n === index));
    menu.children[index].scrollIntoView({block:"nearest"});
    input.setAttribute("aria-activedescendant", menu.children[index].id);
  }
  function update() {
    end = input.selectionStart;
    const match = input.value.slice(0,end).match(/(?:^|\s)@([^@\s]*)$/);
    if (!match || end !== input.selectionEnd) return hide();
    start = end - match[1].length - 1;
    items = choices().filter(x => x.title.toLowerCase().includes(match[1].toLowerCase()));
    if (!items.length) return hide();
    menu.replaceChildren(...items.map((item,i) => {
      const row = document.createElement("button");
      row.id = "mention-" + i;
      row.setAttribute("role","option");
      row.textContent = item.title;
      row.onpointerdown = e => e.preventDefault();
      row.onclick = () => choose(i);
      return row;
    }));
    const r = input.getBoundingClientRect();
    const above = r.top > 250;
    Object.assign(menu.style, {left:r.left+"px", width:Math.min(360,r.width)+"px",
      top:above ? "auto" : r.bottom+6+"px", bottom:above ? innerHeight-r.top+6+"px" : "auto"});
    menu.showPopover();
    focus(0);
  }
  input.addEventListener("input", e => { if (!e.isComposing) update(); });
  input.addEventListener("compositionend", update);
  input.addEventListener("blur", hide);
  input.addEventListener("click", update);
  input.addEventListener("keydown", e => {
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
