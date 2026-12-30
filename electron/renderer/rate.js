const percent = rate => Math.round(rate * 100) + "%";

export function bindRate($, video) {
  const trigger = $("speed"), panel = $("rateMenu"), slider = $("rateSlider"), field = $("rateNumber");
  let tempo;
  const label = () => { trigger.textContent = percent(trigger.value) + (tempo ? " · " + Math.round(tempo * trigger.value) : ""); trigger.title = tempo ? "播放速度，右边是实际的 BPM" : "播放速度"; };
  function set(rate) {
    const n = Math.min(200, Math.max(25, Math.round(Number(rate) * 100) || 100));
    trigger.value = String(n / 100);
    label();
    slider.value = field.value = String(n);
    slider.setAttribute("aria-valuetext", trigger.textContent);
    video.preservesPitch = true;
    video.defaultPlaybackRate = video.playbackRate = n / 100;
  }
  const update = n => set(n / 100);
  function position() {
    const r = trigger.getBoundingClientRect();
    panel.style.left = Math.max(8, r.right - panel.offsetWidth) + "px";
    panel.style.top = (r.top > panel.offsetHeight + 10 ? r.top - panel.offsetHeight - 6 : r.bottom + 6) + "px";
  }
  panel.ontoggle = () => {
    if (!panel.matches(":popover-open")) return;
    position();
    slider.focus({ preventScroll:true });
  };
  window.addEventListener("resize", () => { if (panel.matches(":popover-open")) position(); });
  slider.oninput = () => update(slider.valueAsNumber);
  field.onchange = () => update(field.value ? field.valueAsNumber : slider.valueAsNumber);
  field.onkeydown = e => {
    if (e.key === "Enter") { field.blur(); panel.hidePopover(); trigger.focus(); }
  };
  $("rateDown").onclick = () => update(slider.valueAsNumber - 1);
  $("rateUp").onclick = () => update(slider.valueAsNumber + 1);
  $("rateReset").onclick = () => update(100);
  set(1);
  /** 谱上的速度，读到谱才知道 */
  set.tempo = bpm => { tempo = bpm; label(); };
  return set;
}
