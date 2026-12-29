// Transient turn UI. The conversation retains the original tool transcript.
export function progressCard({ el, icon, since, stop, inspect, confirm }) {
  const root = el("div", "presence");
  const head = el("button", "progress-head");
  head.type = "button";
  const mark = el("span", "progress-icon");
  const label = el("span", "progress-label");
  label.setAttribute("role","status");
  const time = el("span", "progress-time");
  head.append(mark, label, time, icon("chevron-down",13,"progress-chevron"));
  const body = el("div","progress-body"), inner = el("div","progress-inner");
  const list = el("div","progress-list"), actions = el("div","progress-actions");
  inner.append(list, actions);
  body.append(inner);
  root.append(head, body);

  function button(name, title, action, cls = "") {
    const b = el("button", cls);
    b.type = "button";
    b.append(icon(name,14), el("span",null,title));
    b.onclick = action;
    return b;
  }
  const stopButton = button("square","停止",stop,"progress-stop");
  const approval = button("shield","查看请求",confirm,"progress-primary");
  const details = button("monitor","查看过程",() => inspect());
  actions.append(approval,details,stopButton);
  function expand(open) {
    head.setAttribute("aria-expanded", String(open));
    body.inert = !open;
    root.classList.toggle("expanded",open);
  }
  expand(false);
  head.onclick = () => expand(body.inert);
  root.onkeydown = e => {
    if (e.key === "Escape" && !body.inert) {
      e.stopPropagation();
      expand(false);
      head.focus();
    }
  };
  function tick(ms = Date.now() - since) {
    const sec = Math.max(0,Math.floor(ms/1000));
    if (sec >= 1 && root.dataset.state === "wait" && !mark.querySelector(".progress-ring")) {
      mark.replaceChildren(el("span","progress-ring"));
    }
    time.textContent = Math.floor(sec/60) + ":" + String(sec%60).padStart(2,"0");
  }
  function add(step, title) {
    const row = button(step.ok ? "check" : "alert",title,() => inspect(step),"progress-row");
    row.title = title;
    if (!step.ok) row.classList.add("failed");
    const duration = step.startedAt ? ((Date.now() - step.startedAt)/1000).toFixed(1)+"s" : "";
    row.append(el("small",null,duration));
    list.append(row);
    if (list.children.length > 4) list.firstElementChild.remove();
    if (!root.dataset.touched) expand(true);
  }
  head.addEventListener("click", () => {root.dataset.touched = "1";});
  function update(text, state, hasTools) {
    if (root.dataset.state !== state) {
      root.dataset.state = state;
      const glyph = {wait:Date.now()-since < 1000 ? "sparkle" : null,partial:"alert",approval:"shield",done:"check",error:"alert",stopped:"ban"}[state];
      mark.replaceChildren(glyph ? icon(glyph,16) : el("span","progress-ring"));
    }
    const ended = ["done","partial","error","stopped"].includes(state);
    if (label.textContent !== text) {
      label.replaceChildren(el("span",null,text));
      head.title = text;
    }
    approval.hidden = state !== "approval";
    details.hidden = !hasTools || state === "approval";
    stopButton.hidden = ended;
    stopButton.disabled = state === "stopping";
    if (state === "approval") expand(true);
    if (ended) {
      expand(false);
      head.disabled = !hasTools;
    }
  }
  tick();
  return {root,update,tick,add};
}
