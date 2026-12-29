// 用 alphaTab 自带的 SONiVOX 音色库（Apache 2.0，随依赖安装，不联网）发声。
// SF2 里每个音色由若干区域组成：哪段音高用哪条采样、原始音高、循环点和包络。
import { pluck } from "./pluck.js";
const GEN = { startOff:0, endOff:1, loopStartOff:2, loopEndOff:3, startCoarse:4, filter:8, endCoarse:12, pan:17, attack:34, hold:35, decay:36, sustain:37, release:38,
  instrument:41, keys:43, loopStartCoarse:45, attenuation:48, loopEndCoarse:50, coarse:51, fine:52, sample:53, loop:54, scale:56, choke:57, root:58 };
const SUM = new Set([GEN.coarse, GEN.fine, GEN.attenuation, GEN.pan, GEN.filter]);
const seconds = (v, none = -12000) => v === undefined || v <= none ? .001 : 2 ** (v / 1200);

export function readBank(data) {
  const view = new DataView(data), chunk = {}, id = p => String.fromCharCode(...new Uint8Array(data, p, 4));
  for (let p = 12; p + 8 <= view.byteLength;) {
    const size = view.getUint32(p + 4, true);
    if (id(p) === "LIST") for (let q = p + 12; q + 8 <= p + 8 + size;) {
      const n = view.getUint32(q + 4, true);
      chunk[id(q)] = { at:q + 8, size:n };
      q += 8 + n + (n & 1);
    }
    p += 8 + size + (size & 1);
  }
  const u16 = p => view.getUint16(p, true);
  function zones(bags, gens, from, to) {
    const list = [];
    let common = {};
    for (let b = from; b < to; b++) {
      const zone = { ...common }, first = u16(chunk[bags].at + b * 4), last = u16(chunk[bags].at + (b + 1) * 4);
      for (let g = first; g < last; g++) {
        const p = chunk[gens].at + g * 4, op = u16(p);
        zone[op] = op === GEN.keys ? [view.getUint8(p + 2), view.getUint8(p + 3)] : op === GEN.sample || op === GEN.instrument ? u16(p + 2) : view.getInt16(p + 2, true);
      }
      if (zone[GEN.sample] === undefined && zone[GEN.instrument] === undefined) { if (b === from) common = zone; } else list.push(zone);
    }
    return list;
  }
  const presets = new Map();
  for (let i = 0; i < chunk.phdr.size / 38 - 1; i++) {
    const p = chunk.phdr.at + i * 38;
    presets.set(u16(p + 22) + ":" + u16(p + 20), [u16(p + 24), u16(p + 62)]);
  }
  const ready = new Map();
  /** 一个音色在各音高上的区域 */
  return (bank, program) => {
    const key = bank + ":" + program;
    if (ready.has(key)) return ready.get(key);
    const range = presets.get(key), regions = [];
    for (const outer of range ? zones("pbag", "pgen", ...range) : []) {
      const p = chunk.inst.at + outer[GEN.instrument] * 22;
      for (const inner of zones("ibag", "igen", u16(p + 20), u16(p + 42))) {
        const z = { ...inner };
        for (const g of SUM) if (outer[g] !== undefined) z[g] = (z[g] ?? (g === GEN.filter ? 13500 : 0)) + outer[g];
        const s = chunk.shdr.at + z[GEN.sample] * 46, u32 = o => view.getUint32(s + o, true);
        const start = u32(20) + (z[GEN.startOff] ?? 0) + (z[GEN.startCoarse] ?? 0) * 32768, end = u32(24) + (z[GEN.endOff] ?? 0) + (z[GEN.endCoarse] ?? 0) * 32768;
        const [lo, hi] = z[GEN.keys] ?? [0, 127], [a, b] = outer[GEN.keys] ?? [0, 127];
        regions.push({ lo:Math.max(lo, a), hi:Math.min(hi, b), rate:u32(36), choke:z[GEN.choke] || 0,
          root:(z[GEN.root] >= 0 ? z[GEN.root] : view.getUint8(s + 40)) - view.getInt8(s + 41) / 100 - (z[GEN.coarse] ?? 0) - (z[GEN.fine] ?? 0) / 100, scale:(z[GEN.scale] ?? 100) / 100,
          loop:z[GEN.loop] === 1 || z[GEN.loop] === 3 ? [(u32(28) + (z[GEN.loopStartOff] ?? 0) + (z[GEN.loopStartCoarse] ?? 0) * 32768 - start), (u32(32) + (z[GEN.loopEndOff] ?? 0) + (z[GEN.loopEndCoarse] ?? 0) * 32768 - start)] : null,
          level:10 ** (-(z[GEN.attenuation] ?? 0) * .4 / 200), pan:Math.max(-1, Math.min(1, (z[GEN.pan] ?? 0) / 500)),
          filter:z[GEN.filter] < 13000 ? 8.176 * 2 ** (z[GEN.filter] / 1200) : 0,
          attack:seconds(z[GEN.attack]), hold:seconds(z[GEN.hold]), decay:seconds(z[GEN.decay]), release:seconds(z[GEN.release]), sustain:10 ** (-Math.max(0, z[GEN.sustain] ?? 0) / 200),
          pcm:() => new Int16Array(data, chunk.smpl.at + start * 2, Math.max(1, end - start)) });
      }
    }
    ready.set(key, regions);
    return regions;
  };
}

/** 左手技巧落到音高上，单位音分。bend 是推几个半音，glide 是结尾滑向下一个音，from 是从哪里滑进来 */
function expression(ctx, detune, { at, long, bend, release, vibrato, glide, from, fall }, stop) {
  const end = at + long;
  detune.setValueAtTime(from ? from * 100 : 0, at);
  if (from) detune.linearRampToValueAtTime(0, at + Math.min(.1, long * .4));
  if (bend) {
    const up = at + .03 + Math.min(.17, long * .35);
    detune.setValueAtTime(0, at + .03);
    detune.linearRampToValueAtTime(bend * 100, up);
    if (release) { const down = Math.max(up + .02, end - long * .4); detune.setValueAtTime(bend * 100, down); detune.linearRampToValueAtTime(0, Math.min(end, down + .16)); }
  }
  const last = glide || (fall ? -5 : 0);
  if (last) { const go = end - Math.min(fall ? .22 : .11, long * .45), now = bend && !release ? bend * 100 : 0; detune.setValueAtTime(now, go); detune.linearRampToValueAtTime(last * 100, end); }
  if (vibrato) {
    // 揉弦是把弦往上推再放回，只会变高；先直着响一会儿，再慢慢加宽加快
    const begin = at + (bend ? Math.min(.34, long * .55) : Math.min(.28, long * .45));
    if (end - begin < .14) return;
    const lfo = ctx.createOscillator(), depth = ctx.createGain(), lift = ctx.createConstantSource(), wide = Math.min(13, 6 + (end - begin) * 9);
    lfo.frequency.setValueAtTime(4.6, begin);
    lfo.frequency.linearRampToValueAtTime(5.5, begin + .7);
    lift.offset.value = 0;
    for (const p of [depth.gain, lift.offset]) { p.setValueAtTime(0, begin); p.linearRampToValueAtTime(wide, begin + .3); }
    lfo.connect(depth).connect(detune);
    lift.connect(detune);
    lift.start(at); lift.stop(stop);
    lfo.start(at); lfo.stop(stop);
  }
}

/** out 是目的声道。note: { at 秒, long 秒, midi, vel 0–1 }，可带 expression 里的技巧；soft 是不拨弦的音（击勾弦、滑音的落点） */
export function createSynth(ctx, bank, guitar, takes) {
  /** 逐音录音没解好时用的单档录音，响度拉到和建模的弦一样 */
  function recorded(midi) {
    const list = guitar?.(0, 0) ?? [];
    if (!list.length) return;
    const region = list.find(r => midi >= r.lo && midi <= r.hi) ?? (midi < list[0].lo ? list[0] : list.at(-1));
    if (region.gain === undefined) {
      const wave = sample(region).getChannelData(0), n = Math.min(wave.length, region.rate >> 2);
      let sum = 0;
      for (let i = 0; i < n; i++) sum += wave[i] * wave[i];
      region.gain = .16 / Math.sqrt(sum / n || 1);
      // 有的录音开头空着几十毫秒，跳过去才不会拖拍
      let peak = 0, first = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(wave[i]));
      while (first < n && Math.abs(wave[first]) < peak * .15) first++;
      region.skip = Math.max(0, first / region.rate - .002);
    }
    return region;
  }
  const buffers = new Map();
  function sample(region) {
    if (!buffers.has(region)) {
      const pcm = region.pcm(), buffer = ctx.createBuffer(1, pcm.length, region.rate), out = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
      buffers.set(region, buffer);
    }
    return buffers.get(region);
  }
  /** 建模的弦：同一个音、同一档力度只算一次 */
  function string(out, model, note) {
    const bright = model === "real";
    const { at, long, midi, vel, soft, muted } = note, layered = (model === "real" || model === "round") && !muted && takes?.pick(midi, vel), take = layered || model === "real" && !muted && recorded(midi);
    if (model === "real") model = "neck"; else if (model === "round") model = "warm";
    const step = Math.round(vel * 5) / 5, key = [model, midi, step, !!muted].join(":");
    if (!take && !buffers.has(key)) {
      const wave = pluck(ctx.sampleRate, midi, step, model, muted), buffer = ctx.createBuffer(1, wave.length, ctx.sampleRate);
      buffer.copyToChannel(wave, 0);
      buffers.set(key, buffer);
    }
    const source = ctx.createBufferSource(), gain = ctx.createGain(), off = at + Math.max(.05, long), peak = vel ** 1.1 * (take ? take.gain : 1);
    let from = source;
    if (layered) {
      source.buffer = take.buffer;
      source.playbackRate.value = 2 ** ((midi - take.root) / 12);
      if (bright) {
        // 平卷弦直接录进声卡，比琴箱里出来的暗：补回拨弦的亮度，收一点低频
        const low = ctx.createBiquadFilter(), high = ctx.createBiquadFilter();
        low.type = "lowshelf"; low.frequency.value = 260; low.gain.value = -5;
        high.type = "highshelf"; high.frequency.value = 1500; high.gain.value = 11;
        from = source.connect(low).connect(high);
      }
    } else if (take) {
      // 录音只有一档力度，轻弹时收掉一点高频
      const tilt = ctx.createBiquadFilter();
      tilt.type = "lowpass"; tilt.frequency.value = Math.min(ctx.sampleRate / 2.2, 2200 + 7800 * vel); tilt.Q.value = .5;
      from = source.connect(tilt);
      source.buffer = sample(take);
      source.playbackRate.value = 2 ** ((midi - take.root) / 12);
      if (take.loop) { source.loop = true; source.loopStart = take.loop[0] / take.rate; source.loopEnd = take.loop[1] / take.rate; }
    } else source.buffer = buffers.get(key);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak * (soft ? .85 : 1), at + (soft ? .014 : .001));
    gain.gain.setTargetAtTime(0, off, .035);
    from.connect(gain).connect(out);
    if (note.bend || note.vibrato || note.glide || note.from || note.fall) expression(ctx, source.detune, note, off + .3);
    source.start(at, (take ? take.skip : 0) + (soft ? .03 : 0));
    source.stop(off + .3);
    return [{ source, gain, choke:0 }];
  }
  return (out, program, note, drums = false) => {
    if (typeof program === "string") return string(out, program, note);
    const { at, long, midi, vel, soft } = note, moving = note.bend || note.vibrato || note.glide || note.from || note.fall;
    const live = [];
    for (const r of bank(drums ? 128 : 0, program)) {
      if (midi < r.lo || midi > r.hi) continue;
      const source = ctx.createBufferSource(), gain = ctx.createGain(), pan = ctx.createStereoPanner();
      source.buffer = sample(r);
      source.playbackRate.value = 2 ** ((midi - r.root) * r.scale / 12);
      if (r.loop && r.loop[1] - r.loop[0] > 8) { source.loop = true; source.loopStart = r.loop[0] / r.rate; source.loopEnd = r.loop[1] / r.rate; }
      const peak = r.level * vel ** 1.3, g = gain.gain, top = at + Math.max(soft ? .022 : 0, Math.min(r.attack, .4)), off = at + (drums ? 3 : Math.max(.05, long)), end = off + Math.min(.6, Math.max(.05, r.release * .35));
      g.setValueAtTime(0, at);
      g.linearRampToValueAtTime(peak, top);
      // 包络按分贝直线下降，对应振幅的指数衰减
      if (r.sustain < .98) g.setTargetAtTime(peak * r.sustain, top + r.hold, Math.max(.01, r.decay / 11.5));
      if (!drums) g.setTargetAtTime(0, off, (end - off) / 4);
      let node = source;
      if (r.filter) { const f = ctx.createBiquadFilter(); f.frequency.value = Math.min(ctx.sampleRate / 2.2, r.filter * (.6 + vel)); f.Q.value = .3; node = node.connect(f); }
      pan.pan.value = r.pan;
      node.connect(gain).connect(pan).connect(out);
      if (moving) expression(ctx, source.detune, note, end + .1);
      source.start(at, soft ? Math.min(.05, source.buffer.duration / 4) : 0);
      source.stop(end + .1);
      live.push({ source, gain, choke:r.choke });
    }
    return live;
  };
}
