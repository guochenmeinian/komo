// solo 的音色：音色库里的采样，再过一遍失真、箱体、合唱和延迟。全部本机计算。
export const TONES = {
  clean:{ name:"清音", program:27, level:1.8, chorus:.18, delay:.12 },
  jazz:{ name:"爵士", program:26, level:1.05, low:2600 },
  steel:{ name:"木吉他", program:25, level:1.3 },
  nylon:{ name:"尼龙弦", program:24, level:1.2 },
  crunch:{ name:"微过载", program:27, level:.33, drive:9, low:4200, mid:3 },
  fusion:{ name:"融合主音", program:29, level:.3, drive:3, low:3600, mid:4, chorus:.22, delay:.24 },
  lead:{ name:"失真主音", program:30, level:.22, drive:7, low:4600, mid:3, delay:.28 },
  wah:{ name:"哇音", program:27, level:.8, drive:3, wah:true, delay:.1 },
  rhodes:{ name:"电钢", program:4, level:.9, chorus:.3 },
  sax:{ name:"萨克斯", program:65, level:1.3, delay:.14 },
  synth:{ name:"合成主音", program:81, level:.95, low:3800, delay:.26, chorus:.2 },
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
  if (t.drive) { const s = ctx.createWaveShaper(); s.curve = curve(t.drive); s.oversample = "4x"; node = node.connect(filter("highpass", 130)).connect(s); }
  if (t.mid) node = node.connect(filter("peaking", 900, .8, t.mid));
  if (t.low) node = node.connect(filter("lowpass", t.low)).connect(filter("lowpass", t.low * 1.25, .5));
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
  return { input, program:t.program, close() { for (const o of extra) o.stop(); master.disconnect(); } };
}
