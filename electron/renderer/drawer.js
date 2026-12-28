// Snapshot discrete layout changes only. Continuous resizing and scrubbing
// stay on the live renderer, without an extra transition per frame.
export function transition(change) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  document.startViewTransition(change);
}

// The score stays mounted while the conversation opens, closes or changes width.
export function bindDrawer({ $, app }) {
  const toggle = $("askKomo"), grip = $("chatGrip"), chat = $("chat");
  const stored = Number(localStorage.getItem("komo.scoreChatWidth"));
  let width = stored || 370, pointer, pending;
  const setWidth = (n) => {
    width = Math.round(Math.max(310, Math.min(620, n, app.clientWidth - 390)));
    app.style.setProperty("--score-chat-width", width + "px");
    grip.setAttribute("aria-valuenow", width);
  };
  setWidth(width);
  function show(open, focus = true) {
    if (!app.classList.contains("has-song")) return;
    app.classList.toggle("score-focus", !open);
    toggle.setAttribute("aria-expanded", open);
    toggle.title = open ? "Hide chat (⌘E)" : "Ask about this score (⌘E)";
    if (focus) {
      const score = !$("reader").hidden ? $("paper") : $("lane").hidden ? $("tab") : $("lane");
      (open ? $("input") : score).focus({ preventScroll: true });
    }
  }
  toggle.onclick = () => {
    if (!$("notesPane").hidden) { $("noteClose").click(); show(true); return; }
    transition(() => show(app.classList.contains("score-focus")));
  };
  grip.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    pointer = e.pointerId;
    grip.setPointerCapture(pointer);
    app.classList.add("resizing-chat");
  };
  grip.onpointermove = (e) => {
    if (pointer !== e.pointerId) return;
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => setWidth(innerWidth - e.clientX));
  };
  grip.onlostpointercapture = (e) => {
    if (e.pointerId !== pointer) return;
    pointer = undefined;
    app.classList.remove("resizing-chat");
    requestAnimationFrame(() => localStorage.setItem("komo.scoreChatWidth", String(width)));
  };
  grip.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setWidth(($("notesPane").hidden ? chat : $("notesPane")).offsetWidth + (e.key === "ArrowLeft" ? 24 : -24));
    localStorage.setItem("komo.scoreChatWidth", String(width));
  };
  return { show, toggle: () => toggle.click() };
}
