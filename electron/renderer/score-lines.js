// 扫描的谱怎么切：先按空白切成一行一行，再找每行的小节线。只看像素，不认内容；数小节交给这里，模型只管认和弦。

/** gray：一页的灰度（0 黑 255 白），按高 1800 左右的比例最准。返回 [{ top, bottom, columns:[{ from, to }] }]，columns 是从左到右的小节 */
export function scoreLines(gray, w, h) {
  // 纸的底色取中位数，比它深一截的算墨；细灰线也要认得出
  const tones = new Int32Array(256);
  for (let i = 0; i < w * h; i += 7) tones[gray[i]]++;
  let paper = 255, seen = 0;
  while (paper && (seen += tones[paper]) < w * h / 14) paper--;
  const unit = h / 1800, limit = paper - 45, dark = (x, y) => gray[y * w + x] < limit, lines = [];
  const ink = new Int32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (dark(x, y)) ink[y]++;
  // 同一行里和弦、音符、歌词之间的缝小，行与行之间的空白大
  for (let y = 0; y < h; y++) {
    if (ink[y] <= 2) continue;
    let last = y;
    for (let k = y; k < h && k - last < 19 * unit; k++) if (ink[k] > 2) last = k;
    if (last - y > 40 * unit) lines.push({ top:y, bottom:last });
    y = last;
  }
  return lines.flatMap(l => split(l, barlines(dark, w, l, unit), ink, (a, b, top, bottom) => { let n = 0; for (let x = Math.max(0, Math.round(a)); x < Math.min(w, b); x++) for (let y = top; y <= bottom; y++) if (dark(x, y)) { n++; break; } return n; }, w, unit));
}

/** 竖直、够高、上下端对齐的一组细线 */
function barlines(dark, w, { top, bottom }, unit) {
  const found = [], least = 23 * unit;
  for (let x = 0; x < w; x++) for (let y = top; y <= bottom; y++) {
    if (!dark(x, y)) continue;
    let end = y, miss = 0;
    for (let k = y; k <= bottom && miss <= 1; k++) if (dark(x, k)) { end = k; miss = 0; } else miss++;
    if (end - y >= least) found.push({ x, top:y, bottom:end });
    y = end;
  }
  const strokes = [];
  for (const f of found) {
    const s = strokes.find(s => f.x - s.right <= 2 && f.top < s.bottom && f.bottom > s.top);
    if (s) { s.right = f.x; s.top = Math.min(s.top, f.top); s.bottom = Math.max(s.bottom, f.bottom); }
    else strokes.push({ left:f.x, right:f.x, top:f.top, bottom:f.bottom });
  }
  // 真的小节线是一根光杆：两边没有笔画，脚下没有横边。数字 1 有底座，和弦方框的边连着横线，五线谱的线则两边都很长
  const rows = (x, a, b) => { let n = 0; for (let y = Math.round(a); y <= b; y++) if (x >= 0 && x < w && dark(x, y)) n++; return n / Math.max(1, b - a + 1); };
  const reach = (x, step, y) => { let n = 0, miss = 0; for (let k = x + step; k >= 0 && k < w && miss < 2; k += step) if ([-2,-1,0,1,2].some(d => y + d < bottom + 3 && dark(k, y + d))) { n++; miss = 0; } else miss++; return n; };
  const bare = s => {
    const tall = s.bottom - s.top, near = Math.max(3, Math.round(4 * unit)), twin = x => strokes.some(o => o !== s && o.right - o.left <= 8 * unit && x >= o.left - near && x <= o.right + near && Math.abs(o.bottom - s.bottom) < tall * .3);
    const touched = [s.left - near, s.right + near].filter(x => !twin(x) && rows(x, s.bottom - tall * .65, s.bottom - tall * .12) > .2).length;
    if (touched) return touched === 1 ? "near" : false;
    const left = twin(s.left - near) ? 0 : reach(s.left, -1, s.bottom - 1), right = twin(s.right + near) ? 0 : reach(s.right, 1, s.bottom - 1);
    return Math.max(left, right) <= 3 * unit || Math.max(left, right) > 90 * unit;
  };
  // near：一边贴着装饰记号的，留给 split 看它和这一行别的小节线齐不齐
  return strokes.filter(s => s.right - s.left <= 8 * unit).map(s => ({ x:(s.left + s.right) / 2, top:s.top, bottom:s.bottom, is:bare(s) })).filter(s => s.is);
}

/** 空白不够大时几行会连在一起：按小节线所在的高度再分开 */
function split(line, strokes, ink, fill, w, unit) {
  const rows = [];
  for (const s of strokes.filter(s => s.is === true).sort((a, b) => a.bottom - b.bottom)) {
    const row = rows.find(r => Math.abs(r.bottom - s.bottom) <= (s.bottom - s.top) * .5);
    if (row) row.list.push(s); else rows.push({ bottom:s.bottom, list:[s] });
  }
  // 被滑音线挡住一截的小节线会短一点；数字和方框的竖边更短，对不上这一行的高度
  for (const r of rows) {
    const tall = r.list.map(s => s.bottom - s.top).filter(n => n >= 27 * unit).sort((a, b) => a - b), usual = tall[tall.length >> 1] ?? Infinity;
    r.list = r.list.filter(s => s.bottom - s.top >= usual * .82);
    if (r.list.length < 2) continue;
    // 数字 1 比小节线矮一点，所以可以长一点、不能短
    const mid = side => r.list.map(s => s[side]).sort((a, b) => a - b)[r.list.length >> 1], top = mid("top"), bottom = mid("bottom");
    r.list.push(...strokes.filter(s => s.is === "near" && s.top - top <= usual * .04 && top - s.top <= usual * .1 && Math.abs(s.bottom - bottom) <= usual * .04));
  }
  const real = rows.filter(r => r.list.length >= 2).sort((a, b) => a.bottom - b.bottom);
  if (!real.length) return [{ ...line, columns:[] }];
  // 两行之间最宽的那条空白就是分界
  const cuts = real.slice(1).map((r, i) => {
    let best = [0, real[i].bottom], from = real[i].bottom;
    for (let y = from; y <= Math.min(...r.list.map(s => s.top)); y++) if (ink[y] > 2) { if (y - from > best[0]) best = [y - from, from + (y - from >> 1)]; from = y + 1; }
    return best[1];
  });
  return real.map((r, i) => {
    const height = r.list.map(s => s.bottom - s.top).sort((a, b) => a - b)[r.list.length >> 1], bars = [];
    // 双线、反复记号的两根算一根
    for (const x of r.list.map(s => s.x).sort((a, b) => a - b)) if (!bars.length || x - bars.at(-1).at(-1) > height * .6) bars.push([x]); else bars.at(-1).push(x);
    return { top:i ? cuts[i-1] : line.top, bottom:cuts[i] ?? line.bottom, foot:r.bottom, height, columns:columns(bars.map(b => (b[0] + b.at(-1)) / 2), (a, b) => fill(a, b, r.bottom - height, r.bottom), height, w) };
  });
}

/** 小节线之间是小节。行首行尾的线没认出来、而那里还有音符时也算一个；空的和太窄的不算 */
function columns(bars, inked, height, w) {
  const edges = [0, ...bars, w], shift = height * .4;
  return edges.slice(1).map((end, i) => ({ from:Math.max(0, edges[i] - (i ? shift : 0)), to:i === edges.length - 2 ? w : end - shift, ink:inked(edges[i] + height * .3, end - height * .3) }))
    .filter((c, i, all) => c.ink > height * .5 && (i && i < all.length - 1 || c.ink > height * 1.5) && c.to - c.from > height * 1.2).map(({ from, to }) => ({ from, to }));
}

/** PDF 的一页 → 每行一张图：小节涂上底色、顶上写号，交给模型认和弦 */
export async function lineImages(page, number) {
  const unit = page.getViewport({ scale:1 }), viewport = page.getViewport({ scale:2500 / Math.max(unit.width, unit.height) });
  const sheet = document.createElement("canvas");
  sheet.width = Math.ceil(viewport.width); sheet.height = Math.ceil(viewport.height);
  await page.render({ canvas:sheet, viewport }).promise;
  const { width:w, height:h } = sheet, rgba = sheet.getContext("2d").getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = rgba[i*4] * .3 + rgba[i*4+1] * .59 + rgba[i*4+2] * .11;
  const out = [], found = scoreLines(gray, w, h).filter(l => l.columns.length), pad = h / 180, head = 56, k = 1600 / w;
  for (const [i, l] of found.entries()) {
    const top = Math.max(0, l.top - pad), tall = Math.min(h, l.bottom + pad) - top, strip = document.createElement("canvas"), g = strip.getContext("2d");
    strip.width = 1600; strip.height = Math.ceil(tall * k) + head;
    g.fillStyle = "#fff"; g.fillRect(0, 0, strip.width, strip.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(sheet, 0, top, w, tall, 0, head, 1600, tall * k);
    g.font = "44px Helvetica, Arial, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    l.columns.forEach((c, n) => {
      const x = c.from * k, wide = (c.to - c.from) * k, color = n % 2 ? "255,120,0" : "40,110,255";
      g.fillStyle = `rgba(${color},.1)`; g.fillRect(x, head, wide, strip.height);
      g.fillStyle = `rgb(${color})`; g.fillRect(x, 0, wide, head - 2);
      g.fillStyle = "#fff"; g.fillText(String(n + 1), x + wide / 2, head / 2);
    });
    const blob = await new Promise(done => strip.toBlob(done, "image/png"));
    out.push({ page:number, line:i + 1, measures:l.columns.length, image:new Uint8Array(await blob.arrayBuffer()) });
  }
  // 第一页的谱头单独一张：曲名、作者、调、速度
  if (number === 1 && found.length) {
    const top = document.createElement("canvas");
    top.width = 1600; top.height = Math.ceil(h * .16 * k);
    top.getContext("2d").drawImage(sheet, 0, 0, w, h * .16, 0, 0, 1600, h * .16 * k);
    const blob = await new Promise(done => top.toBlob(done, "image/png"));
    out.unshift({ page:1, line:0, measures:0, image:new Uint8Array(await blob.arrayBuffer()) });
  }
  return out;
}
