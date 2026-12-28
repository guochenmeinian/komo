// alphaTab returns SVG strings. Rebuild only drawing primitives so imported
// metadata cannot introduce links, markup, event handlers or external assets.
const NS = "http://www.w3.org/2000/svg";
const shapes = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "text", "tspan", "polygon", "polyline"]);
const geometry = new Set("x y x1 x2 y1 y2 width height cx cy rx ry r d points transform stroke-width stroke-linejoin stroke-linecap stroke-dasharray fill-rule text-anchor dominant-baseline opacity".split(" "));
function drawing(source) {
  const node = document.createElementNS(NS, source.localName);
  for (const { name, value } of source.attributes) {
    if (geometry.has(name)) node.setAttribute(name, value);
    if (name === "class" && value === "at") node.classList.add("at");
    if (name === "stroke" || name === "fill") node.setAttribute(name, value === "none" ? "none" : "currentColor");
  }
  if (source.hasAttribute("style")) {
    const style = document.createElement("span").style;
    style.cssText = source.getAttribute("style");
    for (const key of ["fontSize","fontWeight","fontStyle","fontFamily","dominantBaseline"]) node.style[key] = style[key];
    if (style.stroke === "none") node.style.stroke = "none";
  }
  for (const child of source.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) node.append(child.textContent);
    else if (child.namespaceURI === NS && shapes.has(child.localName)) node.append(drawing(child));
  }
  return node;
}

export function engrave(api, staff, sheet, start, count, zoom, select) {
  const settings = new api.Settings();
  settings.core.engine = "svg";
  settings.core.enableLazyLoading = false;
  Object.assign(settings.display, {
    startBar: start + 1, barCount: count, scale: .88 * zoom,
    staveProfile: api.StaveProfile.ScoreTab, padding: [16, 18, 16, 18]
  });
  const renderer = new api.rendering.ScoreRenderer(settings);
  renderer.width = Math.max(sheet.clientWidth - 2, 440 * zoom);
  sheet.style.width = renderer.width + "px";
  sheet.style.setProperty("--music-size", settings.display.resources.engravingSettings.musicFontSize + "px");
  const parser = new DOMParser();
  let height = 0, failure;
  renderer.error.on(error => { failure = error; });
  renderer.partialRenderFinished.on(part => {
    const root = parser.parseFromString(part.renderResult, "image/svg+xml").documentElement;
    if (root.localName !== "svg") throw Error("谱面绘制失败");
    const svg = drawing(root);
    svg.style.top = part.y + "px";
    svg.style.left = part.x + "px";
    sheet.append(svg);
    height = Math.max(height, part.y + part.height);
  });
  renderer.renderScore(staff.track.score, [staff.track.index]);
  if (failure || !height) throw failure || Error("无法排版此音轨");
  sheet.style.height = height + 20 + "px";
  for (let i = start; i < start + count; i++) {
    const bounds = renderer.boundsLookup.findMasterBarByIndex(i)?.realBounds;
    if (!bounds) continue;
    const button = document.createElement("button");
    button.className = "read-bar";
    button.setAttribute("aria-label", "第 " + (i+1) + " 小节");
    Object.assign(button.style, { left: bounds.x+"px", top: bounds.y+"px", width: bounds.w+"px", height: bounds.h+"px" });
    sheet.append(button);
    select(button, i+1);
  }
}
