// 电吉他逐音录音（Karoryfer Emilyguitar，CC0）：每隔小三度一个音，三档力度，每档录了三遍，连着弹同一个音也不会一模一样。
// emily.bin 开头是目录 [音高, 力度档, 位置, 长度]，后面接着一条条 Opus。解码后很占内存，只解这首歌用到的。
const LAYERS = [.6, .8, Infinity];

export function readTakes(ctx, data) {
  const size = new DataView(data).getUint32(0, true), base = 4 + size, roots = new Map(), ready = new Map(), turn = new Map();
  for (const [root, layer, at, length] of JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size)))) {
    if (!roots.has(root)) roots.set(root, [[], [], []]);
    roots.get(root)[layer].push([base + at, length]);
  }
  const nearest = midi => [...roots.keys()].reduce((a, b) => Math.abs(b - midi) < Math.abs(a - midi) ? b : a);
  async function decode([at, length], root) {
    const buffer = await ctx.decodeAudioData(data.slice(at, at + length)), wave = buffer.getChannelData(0), n = Math.min(wave.length, buffer.sampleRate >> 2);
    let sum = 0, peak = 0, first = 0;
    for (let i = 0; i < n; i++) { sum += wave[i] * wave[i]; peak = Math.max(peak, Math.abs(wave[i])); }
    while (first < n && Math.abs(wave[first]) < peak * .15) first++;
    // 各条响度拉平，轻重只由 vel 决定，力度档只管音色
    return { buffer, root, gain:.16 / Math.sqrt(sum / n || 1), skip:Math.max(0, first / buffer.sampleRate - .002) };
  }
  const loading = new Map();
  return {
    roots:[...roots.keys()],
    /** 先解好这些音高要用的录音 */
    load(midis) {
      return Promise.all([...new Set(midis.map(nearest))].map(root => {
        if (!loading.has(root)) loading.set(root, Promise.all(roots.get(root).map(layer => Promise.all(layer.map(x => decode(x, root))))).then(x => { ready.set(root, x); }, error => { loading.delete(root); throw error; }));
        return loading.get(root);
      }));
    },
    /** 还没解好就返回空，调用的地方换别的音源 */
    pick(midi, vel) {
      const root = nearest(midi), layer = LAYERS.findIndex(x => vel < x), list = ready.get(root)?.[layer];
      if (!list) return;
      const key = root + ":" + layer, n = turn.get(key) ?? 0;
      turn.set(key, n + 1);
      return list[n % list.length];
    },
  };
}
