// 物理建模的弦：不用采样，按弦的长度、拨弦位置和拾音器位置直接算出一次拨弦的波形。
// 两条反射波在延迟线里来回跑，每跑一圈被琴弦和琴桥吃掉一点高频，听起来就是拨弦后慢慢变暗的声音。
export const STRINGS = {
  // pick 拨弦点、pickup 拾音器位置（都是离琴桥的比例），soft 拨片接触宽度（毫秒），damp 每圈高频损失，last 低音弦余音秒数
  neck:{ pick:.17, pickup:.24, soft:.42, damp:.2, last:11, peak:[3000, 1.1], noise:.05 },
  bridge:{ pick:.12, pickup:.09, soft:.24, damp:.14, last:13, peak:[4200, 1.6], noise:.07 },
  warm:{ pick:.24, pickup:.27, soft:.7, damp:.34, last:8, peak:[1900, .8], noise:.025 },
  steel:{ pick:.16, pickup:0, soft:.16, damp:.16, last:7, peak:[7500, .7], noise:.1, body:[[105, 3, 5], [205, 4, 4], [420, 2, 2]] },
  nylon:{ pick:.22, pickup:0, soft:.75, damp:.36, last:4.5, peak:[3800, .7], noise:.03, body:[[98, 3, 6], [196, 4, 5], [390, 2, 2]] },
};

function lowpass(data, rate, [frequency, q]) {
  const w = 2 * Math.PI * Math.min(frequency, rate * .45) / rate, a = Math.sin(w) / (2 * q), c = Math.cos(w), n = 1 + a;
  const b0 = (1 - c) / 2 / n, b1 = (1 - c) / n, a1 = -2 * c / n, a2 = (1 - a) / n;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) { const x = data[i], y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; data[i] = y; }
}
function peaking(data, rate, [frequency, q, db]) {
  const g = 10 ** (db / 40), w = 2 * Math.PI * frequency / rate, a = Math.sin(w) / (2 * q), c = Math.cos(w), n = 1 + a / g;
  const b0 = (1 + a * g) / n, b1 = -2 * c / n, b2 = (1 - a * g) / n, a2 = (1 - a / g) / n;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) { const x = data[i], y = b0 * x + b1 * x1 + b2 * x2 - b1 * y1 - a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y; data[i] = y; }
}

/** 一次拨弦的波形。vel 0–1，越重越亮；muted 是闷音 */
export function pluck(rate, midi, vel, model, muted = false) {
  const m = STRINGS[model], hz = 440 * 2 ** ((midi - 69) / 12), period = rate / hz;
  const last = muted ? .22 : m.last * 2 ** (-(midi - 40) / 22), size = Math.ceil(rate * Math.min(5, muted ? .4 : last * .9));
  const out = new Float32Array(size), damp = Math.min(.48, muted ? .46 : m.damp);
  // 拨片划过弦：一个很窄的推力，加几毫秒的摩擦声；弦上离琴桥 pick 处被拨，反射回来抵消掉一组泛音
  const width = Math.max(2, Math.round(rate * m.soft * (1.55 - vel) / 1000)), scrape = Math.round(rate * .004), push = new Float32Array(Math.ceil(period) + width + scrape + 2);
  let seed = midi * 7919 + 13;
  const noise = () => { seed = seed * 1103515245 + 12345 & 0x7fffffff; return seed / 0x3fffffff - 1; };
  const back = Math.max(1, Math.round(period * m.pick));
  for (let i = 0; i < width; i++) { const v = (1 - Math.cos(2 * Math.PI * (i + .5) / width)) / width; push[i] += v; push[i + back] -= v; }
  for (let i = 0; i < scrape; i++) push[i] += noise() * m.noise * vel * (1 - i / scrape) / width;
  // 弦同时上下和左右振动，两个方向的音高差一点点，余音里才有缓慢的起伏
  for (const [cents, share, life] of [[0, .72, 1], [1.4, .28, .62]]) {
    const loop = period / 2 ** (cents / 1200) - damp, whole = Math.floor(loop - .1), part = loop - whole, c = (1 - part) / (1 + part);
    const line = new Float32Array(whole), keep = 10 ** (-3 / (hz * last * life));
    let at = 0, before = 0, x1 = 0, y1 = 0;
    for (let i = 0; i < size; i++) {
      const read = line[at], soft = (1 - damp) * read + damp * before;
      before = read;
      const y = c * soft + x1 - c * y1;
      x1 = soft; y1 = y;
      line[at] = keep * y + (i < push.length ? push[i] : 0);
      out[i] += share * line[at];
      if (++at === whole) at = 0;
    }
  }
  // 拾音器只听到弦上的一点
  if (m.pickup) { const d = Math.max(1, Math.round(period * m.pickup)); for (let i = size - 1; i >= d; i--) out[i] -= .85 * out[i - d]; }
  lowpass(out, rate, [m.peak[0] * (.7 + .45 * vel), m.peak[1]]);
  for (const b of m.body ?? []) peaking(out, rate, b);
  let sum = 0;
  const head = Math.min(size, Math.round(rate * .25));
  for (let i = 0; i < head; i++) sum += out[i] * out[i];
  const gain = .16 / Math.sqrt(sum / head || 1), fade = Math.min(size, Math.round(rate * .05));
  for (let i = 0; i < size; i++) out[i] *= gain * (i > size - fade ? (size - i) / fade : 1);
  return out;
}
