// MusicXML divisions = 24 per quarter. Group equal starts and lengths as chords,
// then allocate independent voices when a note rings across another attack.
import { TUNING } from "./chords.js";

const pitch = (midi, tag) => {
  const name = "C C# D D# E F F# G G# A A# B".split(" ")[midi % 12];
  return `<${tag}step>${name[0]}</${tag}step>` +
    (name[1] ? `<${tag}alter>1</${tag}alter>` : "") +
    `<${tag}octave>${Math.floor(midi / 12) - 1}</${tag}octave>`;
};
export const guitarStaff = '<clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>' +
  [...TUNING].reverse().map((n,i) => `<staff-tuning line="${i+1}">${pitch(n,"tuning-")}</staff-tuning>`).join("") + '</staff-details>';

const durations = new Map();
for (const [i,type] of ["whole","half","quarter","eighth","16th","32nd"].entries()) {
  const ticks = 96 / 2**i;
  durations.set(ticks, `<type>${type}</type>`);
  if (ticks % 2 === 0) durations.set(ticks * 1.5, `<type>${type}</type><dot/>`);
}
const sizes = [...durations.keys()].sort((a,b)=>b-a);

export function tabMeasures(tab, bars) {
  if (!Array.isArray(tab) || !tab.length || tab.length > 4096) throw Error("TAB 需要 1–4096 个音符");
  const notes = bars.map(() => []);
  for (const {bar,beat,length,string,fret} of tab) {
    if (!Number.isInteger(bar) || bar < 1 || bar > bars.length) throw Error("TAB 小节越界：" + bar);
    const {unit,beats} = bars[bar-1];
    const start = Math.round((beat-1)*unit), duration = Math.round(length*unit);
    const fail = reason => { throw Error(`第 ${bar} 小节第 ${beat} 拍：${reason}`); };
    if (!Number.isInteger(string) || string<1 || string>6 || !Number.isInteger(fret) || fret<0 || fret>22) fail("弦号应为 1–6，品位应为 0–22");
    if (!Number.isFinite(beat) || start<0 || start%3 || Math.abs((beat-1)*unit-start)>1e-5) fail("起音请对齐三十二分音符");
    if (!Number.isFinite(length) || !durations.has(duration) || Math.abs(length*unit-duration)>1e-5) fail("请使用全音符至三十二分音符或支持的附点时值");
    if (start+duration>beats*unit) fail("音符超出小节");
    notes[bar-1].push({start,duration,string,fret});
  }
  return notes.map((list,i) => {
    const total = bars[i].unit * bars[i].beats;
    if (!Number.isInteger(bars[i].beats) || bars[i].beats>16) throw Error(`第 ${i+1} 小节的拍号不支持吉他视图`);
    const ends = Array(7).fill(0), voices = [[]];
    for (const note of list.sort((a,b)=>a.start-b.start || b.duration-a.duration || a.string-b.string)) {
      const {start,duration,string} = note;
      if (ends[string]>start) throw Error(`第 ${i+1} 小节第 ${string} 弦的音符重叠`);
      ends[string]=start+duration;
      const group=voices.find(v=>v.at(-1)?.start===start && v.at(-1).duration===duration);
      if (group) group.at(-1).notes.push(note);
      else {
        let voice=voices.find(v=>!v.length || v.at(-1).end<=start);
        if (!voice) { voice=[]; voices.push(voice); }
        voice.push({start,duration,end:start+duration,notes:[note]});
      }
    }
    return voices.map((events,v) => {
      let cursor=0, xml=v ? `<backup><duration>${total}</duration></backup>` : "";
      const timing = d => `<duration>${d}</duration><voice>${v+1}</voice>${durations.get(d)}`;
      function restTo(at) {
        while (cursor<at) {
          const d=sizes.find(n=>n<=at-cursor);
          xml+=`<note><rest/>${timing(d)}</note>`;
          cursor+=d;
        }
      }
      for (const {start,duration,end,notes} of events) {
        restTo(start);
        notes.forEach(({string,fret},j)=>{
          xml+=`<note>${j ? "<chord/>" : ""}<pitch>${pitch(TUNING[string-1]+fret,"")}</pitch>${timing(duration)}<notations><technical><string>${string}</string><fret>${fret}</fret></technical></notations></note>`;
        });
        cursor=end;
      }
      restTo(total);
      return xml;
    }).join("");
  });
}
