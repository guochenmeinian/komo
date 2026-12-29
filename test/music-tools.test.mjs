import assert from "node:assert/strict";
import { test } from "node:test";
import { chartLink, searchLink } from "../electron/ireal.mjs";
import { hz, pitch, targetFor } from "../electron/renderer/tuner.js";

test("iReal Pro 搜索编码曲名，输入不会替换协议", () => {
  const name = "练习 #3 & 4/?";
  assert.equal(searchLink(" " + name), "irealb://search?" + encodeURIComponent(name));
  assert.throws(() => searchLink(" "));
  assert.throws(() => searchLink({}));
});
const song = (chords, beatsPerBar = 4) => ({
  title: "练习=1", score: {beats:new Array(200), firstBeat:2, beatsPerBar, chords}
});
test("选区继承上一个和弦，保留低音、调号和拍位，不重复移调", () => {
  const sample = song([{beat:2,name:"F♯m7/A"}]);
  const url = chartLink(sample, {from:2,to:2},"F#-","Medium Swing");
  assert.ok(url.startsWith("irealbook://"));
  const fields = decodeURIComponent(url.slice("irealbook://".length)).split("=");
  assert.deepEqual(fields, ["练习 1 (2-2)","","Medium Swing","F#-","n","T44[F#-7/A   Z"]);
});
test("空拍、连续换和弦和 3/4 拍", () => {
  const link = chartLink(song([{beat:3,name:"B♭maj7"}],3),{from:1,to:1},"Bb","Pop");
  assert.ok(decodeURIComponent(link).endsWith("T34[n,Bb^7 Z"));
});
test("拒绝无效范围、非整拍、不支持的写法及调号注入", () => {
  const one = {from:1,to:1};
  const sample = song([{beat:2,name:"C"}]);
  for (const r of [{from:0,to:1},{from:1,to:51},{from:3,to:1},null])
    assert.throws(() => chartLink(sample,r,"C","Pop"));
  assert.throws(() => chartLink(sample,one,"C=n=","Pop"));
  assert.throws(() => chartLink(song([{beat:2.5,name:"C"}]),one,"C","Pop"), /非整拍/);
  assert.throws(() => chartLink(song([{beat:2,name:"C|"}]),one,"C","Pop"), /写法/);
});
test("标准六弦、降半音、降全音和 Drop D：泛音强、音高有偏差时仍识别基频", () => {
  for (const [tuning,strings] of Object.entries({standard:[40,45,50,55,59,64],dropD:[38],flat:[39,44,49,54,58,63],whole:[38,43,48,53,57,62]})) {
    for (const midi of strings) for (const rate of [44100,48000]) for (const cents of [-23,0,17]) {
      const f = hz(midi)*2**(cents/1200);
      const input = Float32Array.from({length:4096},(_,i) => {
        const phase = i*2*Math.PI*f/rate;
        return .2*Math.sin(phase) + .4*Math.sin(2*phase) + .05*Math.sin(3*phase);
      });
      assert.deepEqual(targetFor(pitch(input,rate), tuning),{midi,cents});
    }
  }
  assert.equal(hz(45),110);
  assert.equal(targetFor(110,"standard",40).midi,40);
});
test("静音、直流和白噪声不返回音高", () => {
  const data = new Float32Array(4096);
  assert.equal(pitch(data,48000),undefined);
  assert.equal(pitch(data.fill(.4),48000),undefined);
  let seed = 42;
  assert.equal(pitch(data.map(() => ((seed = (seed*16807)%2147483647)/2147483647)-.5),48000),undefined);
});
