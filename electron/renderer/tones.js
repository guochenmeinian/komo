// solo 的音色。电吉他是逐音录音（takes.js：Karoryfer Emilyguitar，CC0），real 补了亮度，round 是原本的圆润；木吉他、尼龙弦和闷音是物理建模的弦（pluck.js）。都过一遍压缩、过载、箱体、合唱和延迟，其他乐器用音色库采样。全部本机计算。
// program 是采样音色的编号；有 string 的不用音色库：real 和 round 是录音，其他是建模的弦
export const TONES = {
  clean:{ name:"清音", program:27, string:"real", level:0.409, squeeze:.5, soft:2, cab:"clean", chorus:.16, delay:.14 },
  jazz:{ name:"爵士", program:26, string:"round", level:0.423, squeeze:.45, soft:2, cab:"warm" },
  steel:{ name:"木吉他", program:25, string:"steel", level:1.05 },
  nylon:{ name:"尼龙弦", program:24, string:"nylon", level:1.5 },
  crunch:{ name:"微过载", program:27, string:"real", level:0.243, squeeze:.3, drive:3.5, mid:3, cab:"drive", delay:.08 },
  fusion:{ name:"融合主音", program:29, string:"real", level:0.151, squeeze:.7, drive:7, mid:5, cab:"smooth", chorus:.12, delay:.24 },
  lead:{ name:"失真主音", program:30, string:"real", level:0.151, squeeze:.6, drive:18, mid:5, cab:"drive", delay:.26 },
  wah:{ name:"哇音", program:27, string:"real", level:0.295, squeeze:.4, drive:3, wah:true, cab:"drive", delay:.1 },
  rhodes:{ name:"电钢", program:4, level:.9, chorus:.3 },
  sax:{ name:"萨克斯", program:65, level:1.3, delay:.14 },
  synth:{ name:"合成主音", program:81, level:.95, low:3800, delay:.26, chorus:.2 },
};
// 箱体：喇叭放不出的低频和高频切掉，纸盆的共振和咬音留下
const CABS = {
  clean:[["highpass", 80, .8], ["peaking", 220, .8, 3], ["peaking", 2400, .9, -2.5], ["lowpass", 4200, .7]],
  warm:[["highpass", 75, .8], ["peaking", 190, .9, 3], ["peaking", 900, .8, -2], ["lowpass", 3000, .7]],
  drive:[["highpass", 95, .9], ["peaking", 125, 1.1, 3], ["peaking", 420, .8, -3], ["peaking", 2500, 1.1, 4.5], ["lowpass", 4700, .9], ["lowpass", 5400, .7]],
  smooth:[["highpass", 90, .8], ["peaking", 150, 1, 2], ["peaking", 1100, .7, 2.5], ["lowpass", 3400, .8], ["lowpass", 4200, .7]],
};
export const toneOf = name => TONES[name] ? name : "clean";

const curves = new Map();
function curve(amount) {
  if (!curves.has(amount)) curves.set(amount, Float32Array.from({ length:2049 }, (_, i) => { const x = i / 1024 - 1; return Math.tanh(amount * x + .12 * amount * x * x) / Math.tanh(amount * 1.12); }));
  return curves.get(amount);
}
/** 接在 out 前面的效果链，返回要往里送声音的节点和收尾函数。bpm 决定延迟时间 */
export function createTone(ctx, out, name, bpm) {
  const t = TONES[toneOf(name)], input = ctx.createGain(), extra = [];
  const filter = (type, frequency, Q = .7, gain = 0) => { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = frequency; f.Q.value = Q; f.gain.value = gain; return f; };
  const wave = (rate, depth, target) => { const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = rate; g.gain.value = depth; o.connect(g).connect(target); o.start(); extra.push(o); };
  let node = input;
  if (t.wah) { const f = filter("bandpass", 950, 2.2); wave(bpm / 60, 620, f.frequency); node = node.connect(f); const up = ctx.createGain(); up.gain.value = 2.2; node = node.connect(up); }
  if (t.squeeze) { const c = ctx.createDynamicsCompressor(), up = ctx.createGain(); c.threshold.value = -14 - 22 * t.squeeze; c.ratio.value = 2 + 6 * t.squeeze; c.knee.value = 12; c.attack.value = .006; c.release.value = .16; up.gain.value = 1 + .8 * t.squeeze; node = node.connect(c).connect(up); }
  // 清音也过一点电子管似的饱和，拨弦那一下不会冒出尖峰
  if (t.soft) { const c = ctx.createWaveShaper(); c.curve = curve(t.soft); c.oversample = "2x"; node = node.connect(c); }
  if (t.drive) { const s = ctx.createWaveShaper(); s.curve = curve(t.drive); s.oversample = "4x"; node = node.connect(filter("highpass", 150)).connect(filter("peaking", 760, .7, t.mid ?? 0)).connect(s).connect(filter("highpass", 30)); }
  if (t.low) node = node.connect(filter("lowpass", t.low)).connect(filter("lowpass", t.low * 1.25, .5));
  for (const c of CABS[t.cab] ?? []) node = node.connect(filter(...c));
  const master = ctx.createGain();
  master.gain.value = t.level;
  node.connect(master);
  if (t.chorus) { const d = ctx.createDelay(.05), wet = ctx.createGain(); d.delayTime.value = .014; wet.gain.value = t.chorus; wave(.8, .0028, d.delayTime); node.connect(d).connect(wet).connect(master); }
  if (t.delay) {
    const d = ctx.createDelay(1.5), back = ctx.createGain(), wet = ctx.createGain();
    d.delayTime.value = Math.min(1.4, 60 / bpm * .75); back.gain.value = .28; wet.gain.value = t.delay;
    node.connect(d); d.connect(filter("lowpass", 2600)).connect(back).connect(d); d.connect(wet).connect(master);
  }
  master.connect(out);
  return { input, program:t.program, string:t.string, close() { for (const o of extra) o.stop(); master.disconnect(); } };
}
