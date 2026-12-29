// Low to high. All measurements stay in this renderer.
const presets = {
  standard: [40,45,50,55,59,64],
  dropD: [38,45,50,55,59,64],
  flat: [39,44,49,54,58,63],
  whole: [38,43,48,53,57,62],
};
const names = ["C","D♭","D","E♭","E","F","G♭","G","A♭","A","B♭","B"];
const label = midi => names[midi%12] + (Math.floor(midi/12)-1);
export const hz = midi => 440 * 2 ** ((midi-69)/12);

// YIN cumulative mean normalized difference, first reliable trough, then sub-sample interpolation.
export function pitch(samples, rate) {
  const max = Math.ceil(rate / 58), min = Math.floor(rate / 405);
  const size = samples.length - max;
  if (size < max) return;
  let sum = 0, power = 0;
  for (const v of samples) { sum += v; power += v*v; }
  if (power / samples.length - (sum / samples.length)**2 < 0.000009) return;
  const d = new Float32Array(max+1);
  let total = 0;
  for (let lag = 1; lag <= max; lag++) {
    let error = 0;
    for (let i = 0; i < size; i++) {
      const delta = samples[i] - samples[i+lag];
      error += delta*delta;
    }
    total += error;
    d[lag] = total ? error*lag/total : 1;
    const k = lag-1;
    if (k >= min && d[k] < .14 && d[k] <= d[k-1] && d[k] < d[lag]) {
      const shift = .5*(d[k-1]-d[lag])/(d[k-1]+d[lag]-2*d[k]);
      return rate/(k+shift);
    }
  }
}

export function targetFor(frequency, tuning, lock) {
  const strings = presets[tuning];
  const offset = midi => 1200*Math.log2(frequency/hz(midi));
  const midi = lock ?? strings.reduce((a,b) => Math.abs(offset(a)) < Math.abs(offset(b)) ? a : b);
  return { midi, cents: Math.round(offset(midi)) };
}

export function bindTuner($, el) {
  const dialog = $("tunerDialog"), tuning = $("tunerPreset"), buttons = $("tunerStrings");
  const meter = $("tunerMeter"), note = $("tunerNote"), hint = $("tunerHint"), value = $("tunerValue");
  let audio, stream, timer, revision = 0, lock, previous, last = 0;
  function clear(message) {
    previous = undefined;
    note.textContent = lock ? label(lock) : "—";
    hint.textContent = message;
    value.textContent = lock ? hz(lock).toFixed(1) + " Hz" : "A4 = 440 Hz";
    meter.classList.remove("reading");
    dialog.classList.remove("in-tune");
    for (const b of buttons.children) b.classList.remove("heard");
  }
  function strings() {
    buttons.replaceChildren(...presets[tuning.value].map((midi,i) => {
      const b = el("button");
      b.append(el("small", null, 6-i + " 弦"), el("strong", null, label(midi)));
      b.setAttribute("aria-pressed", midi === lock);
      b.onclick = () => { lock = lock === midi ? undefined : midi; strings(); };
      return b;
    }));
    $("tunerAuto").setAttribute("aria-pressed", !lock);
    if (stream) clear("轻拨一根空弦");
  }
  function stop() {
    revision++;
    clearInterval(timer);
    stream?.getTracks().forEach(t => t.stop());
    stream = undefined;
    if (audio) void audio.close().catch(() => {});
    audio = undefined;
  }
  function failed(message) {
    stop();
    clear(message);
    $("tunerRetry").hidden = false;
  }
  async function start() {
    stop();
    const run = revision;
    $("tunerRetry").hidden = true;
    clear("正在连接麦克风…");
    try {
      const input = await navigator.mediaDevices.getUserMedia({audio:{
        echoCancellation:false, noiseSuppression:false, autoGainControl:false, channelCount:1
      }, video:false});
      if (run !== revision || !dialog.open) { input.getTracks().forEach(t => t.stop()); return; }
      stream = input;
      input.getAudioTracks()[0].onended = () => { if (run === revision) failed("麦克风已断开"); };
      audio = new AudioContext({sampleRate:48000});
      const analyser = audio.createAnalyser();
      analyser.fftSize = 2 ** Math.ceil(Math.log2(audio.sampleRate * .08));
      audio.createMediaStreamSource(input).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      await audio.resume();
      if (run !== revision) return;
      clear("轻拨一根空弦");
      timer = setInterval(() => {
        analyser.getFloatTimeDomainData(samples);
        const raw = pitch(samples, audio.sampleRate);
        if (!raw) {
          if (previous && performance.now()-last > 650) clear("轻拨一根空弦");
          return;
        }
        last = performance.now();
        const f = previous && Math.abs(raw/previous-1)<.02 ? .6*previous+.4*raw : raw;
        previous = f;
        const {midi,cents} = targetFor(f,tuning.value,lock);
        const ok = Math.abs(cents)<=3;
        note.textContent = label(midi);
        value.textContent = f.toFixed(1) + " Hz   ·   " + (cents>0?"+":"") + cents + " 音分";
        hint.textContent = ok ? "音准" : Math.abs(cents)>100 ? "请核对弦号和八度" : cents<0 ? "偏低，稍微拧紧" : "偏高，稍微放松";
        dialog.classList.toggle("in-tune",ok);
        meter.classList.add("reading");
        meter.style.setProperty("--position", 50 + Math.min(50,Math.max(-50,cents)) + "%");
        Array.from(buttons.children).forEach((b,i) => b.classList.toggle("heard", presets[tuning.value][i]===midi));
      }, 65);
    } catch (e) {
      if (run === revision) failed(e.name === "NotAllowedError" ? "请在系统隐私设置中允许麦克风访问" : "麦克风不可用，请检查输入设备");
    }
  }
  $("tunerRetry").onclick = start;
  $("tunerAuto").onclick = tuning.onchange = () => { lock = undefined; strings(); };
  dialog.onclose = () => { if (!dialog.open) stop(); };
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && dialog.open) { stop(); dialog.close(); }
  });
  return () => {
    $("video").pause();
    lock = undefined;
    strings();
    dialog.showModal();
    void start();
  };
}
