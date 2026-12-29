// Snapshot discrete layout changes only. Continuous resizing and scrubbing
// stay on the live renderer, without an extra transition per frame.
export function transition(change) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  document.startViewTransition(change);
}

// The score stays mounted while the conversation opens or closes. Widths live in panes.js.
export function bindDrawer({ $, app }) {
  const toggle = $("askKomo");
  const drawer = { show, toggle: () => toggle.click(), opened() {} };
  function show(open, focus = true) {
    if (!app.classList.contains("has-song")) return;
    app.classList.toggle("score-focus", !open);
    if (open) drawer.opened();
    toggle.setAttribute("aria-expanded", open);
    toggle.title = open ? "Hide chat (⌘E)" : "Ask about this score (⌘E)";
    if (focus) {
      const score = !$("reader").hidden ? $("paper") : $("lane").hidden ? $("tab") : $("lane");
      (open ? $("input") : score).focus({ preventScroll: true });
    }
  }
  toggle.onclick = () => {
    transition(() => show(app.classList.contains("score-focus")));
  };
  return drawer;
}
