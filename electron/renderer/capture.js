// Freeze only Komo's web contents. Nothing is saved or attached until the user
// selects a rectangle and submits the composer.
export function bindCapture({ $, ask, toast, accept }) {
  const overlay = $("captureOverlay"), trigger = $("captureArea");
  const image = overlay.querySelector("img"), box = overlay.querySelector(".capture-box");
  let start, version = 0;
  function cancel() {
    ++version;
    start = null;
    box.hidden = true;
    if (overlay.open) overlay.close();
    image.removeAttribute("src");
    trigger.disabled = false;
  }
  overlay.oncancel = cancel;
  overlay.querySelector("button").onclick = cancel;
  window.addEventListener("resize", () => { if (overlay.open) cancel(); });
  trigger.onclick = async () => {
    const current = ++version;
    trigger.disabled = true;
    try {
      const bytes = await ask("captureArea");
      const src = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([bytes], {type:"image/png"}));
      });
      if (version !== current) return;
      image.src = src;
      await image.decode();
      if (version === current) overlay.showModal();
    } catch {
      if (version === current) { cancel(); toast("无法截取当前窗口，请重试"); }
    }
  };
  overlay.onpointerdown = e => {
    if (e.button || !e.isPrimary || e.target.closest("button")) return;
    start = { x:e.clientX, y:e.clientY, id:e.pointerId };
    overlay.setPointerCapture(e.pointerId);
  };
  function rectangle(e) {
    const x = Math.max(0, Math.min(innerWidth, e.clientX)), y = Math.max(0, Math.min(innerHeight,e.clientY));
    return [Math.min(start.x,x), Math.min(start.y,y), Math.abs(x-start.x), Math.abs(y-start.y)];
  }
  overlay.onpointermove = e => {
    if (start?.id !== e.pointerId) return;
    box.hidden = false;
    rectangle(e).forEach((v,i) => box.style[["left","top","width","height"][i]] = v+"px");
  };
  overlay.onpointercancel = cancel;
  overlay.onpointerup = e => {
    if (start?.id !== e.pointerId) return;
    const [x,y,w,h] = rectangle(e);
    start = null;
    box.hidden = true;
    if (w < 8 || h < 8) return;
    const sx = image.naturalWidth / innerWidth, sy = image.naturalHeight / innerHeight;
    const crop = document.createElement("canvas");
    const scale = Math.min(1,1800 / Math.max(w*sx,h*sy));
    crop.width = Math.round(w*sx*scale);
    crop.height = Math.round(h*sy*scale);
    // 外壳是透明的，先垫底色，免得发给模型的图缺一块
    const pen = crop.getContext("2d");
    pen.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--shell");
    pen.fillRect(0,0,crop.width,crop.height);
    pen.drawImage(image,x*sx,y*sy,w*sx,h*sy,0,0,crop.width,crop.height);
    cancel();
    accept(crop);
  };
  return cancel;
}
