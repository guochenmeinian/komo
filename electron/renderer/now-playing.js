// 离开的标签还在放音乐时，标签栏上留一个小条：点名字回到那份谱，点左边停下。
// 同一时间只有一处在响：别处开始播放就先停掉它。
export function createNowPlaying({ $ }) {
  const box = $("nowPlaying");
  let current;
  /** source: { key, name, stop(), go() } */
  function show(source) {
    if (current && current.key !== source.key) current.stop();
    current = source;
    box.hidden = false;
    $("nowName").textContent = source.name;
    $("nowName").title = "回到「" + source.name + "」";
  }
  /** 只收起小条，不碰声音；带 key 时只收自己的 */
  function hide(key) {
    if (!current || (key !== undefined && current.key !== key)) return;
    current = undefined;
    box.hidden = true;
  }
  function stop(key) {
    const source = current;
    if (!source || (key !== undefined && source.key !== key)) return;
    hide();
    source.stop();
  }
  $("nowStop").onclick = () => stop();
  $("nowName").onclick = () => current?.go();
  return { show, hide, stop };
}
