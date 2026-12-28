// Native range input keeps keyboard support. During a drag the pointer owns the
// timeline and the decoder receives at most one outstanding preview request.
export function bindScrubber({ slider, video, render, commit, play }) {
  let drag, previewFrame, previewTimer;
  const target = () => slider.valueAsNumber / Number(slider.max) * video.duration;
  function preview() {
    previewFrame = 0;
    if (!drag) return;
    render();
    if (!previewTimer) previewTimer = setTimeout(() => {
      previewTimer = 0;
      if (drag && !video.seeking && Math.abs(video.currentTime - drag.time) > 0.05) video.currentTime = drag.time;
    }, 90);
  }
  function reset() {
    drag = null;
    clearTimeout(previewTimer);
    cancelAnimationFrame(previewFrame);
    previewTimer = previewFrame = 0;
    slider.classList.remove("scrubbing");
  }
  function finish(event) {
    if (!drag || (event.pointerId != null && event.pointerId !== drag.id)) return;
    const { time, resume, origin } = drag;
    reset();
    commit(event.type === "pointercancel" ? origin : time);
    if (resume && event.type !== "blur") void play();
  }
  slider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !e.isPrimary || !Number.isFinite(video.duration)) return;
    drag = { id: e.pointerId, origin: video.currentTime, time: video.currentTime, resume: !video.paused };
    video.pause();
    slider.classList.add("scrubbing");
  });
  slider.addEventListener("input", () => {
    if (!Number.isFinite(video.duration)) return;
    if (!drag) return commit(target());
    drag.time = target();
    if (!previewFrame) previewFrame = requestAnimationFrame(preview);
  });
  window.addEventListener("pointerup", finish, true);
  window.addEventListener("pointercancel", finish, true);
  window.addEventListener("blur", finish);
  return { reset, get time() { return drag?.time; } };
}
