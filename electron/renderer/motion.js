// 界面动画的公共部分。只动 transform、opacity 和 clip-path，不触发重排；系统要求减少动态时全部跳过。
const still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)") ?? { matches:true };
export const EASE = "cubic-bezier(.22,1,.36,1)";
export const move = (node, frames, duration = 260) => still.matches || !node?.animate ? undefined : node.animate(frames, { duration, easing:EASE });
/** 换了一块内容：轻轻浮上来 */
export const enter = node => move(node, [{ opacity:0, transform:"translateY(5px)" }, { opacity:1, transform:"none" }], 200);

/** 标签关掉：原地留一个空壳收窄，旁边的标签跟着滑过来 */
export function collapse(node) {
  const width = node.offsetWidth, next = node.nextSibling, box = node.parentElement;
  node.remove();
  if (!width || !box || still.matches) return;
  const shell = document.createElement("i");
  shell.className = "tab-gap";
  shell.setAttribute("aria-hidden", "true");
  box.insertBefore(shell, next?.parentNode === box ? next : null);
  // 收到负的一个间距，结束时旁边的标签正好在位
  const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
  shell.animate([{ width:width + "px" }, { width:0, marginRight:-gap + "px" }], { duration:220, easing:EASE, fill:"forwards" }).onfinish = () => shell.remove();
}

/**
 * 播放位置。音视频报的时间一格一格地跳，直接拿来画会一顿一顿；
 * 这里按速度匀着走，和报的时间慢慢对齐，差得多（跳转、循环）就直接跟过去。
 */
export function steadyClock() {
  let shown, last;
  const clock = (time, rate = 1, now = performance.now()) => {
    const guess = shown + (now - last) / 1000 * rate;
    shown = last === undefined || now - last > 250 || Math.abs(guess - time) > .12 ? time : guess + (time - guess) * .08;
    last = now;
    return shown;
  };
  clock.reset = () => { shown = last = undefined; };
  return clock;
}
