/** 每首歌只保留最近的练习位置和打卡日期，按本地自然周统计。 */
export interface Practice {
  at: number;
  from: number;
  to: number;
  speed: number;
  goal: number;
  days: string[];
}

function dateKey(d: Date) {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

export function recordPractice(previous: Practice | undefined, bars: { from: number; to: number }, speed: unknown, goal: unknown, now = new Date()): Practice {
  if (typeof speed !== "number" || ![0.5, 0.75, 1].includes(speed)) throw new Error("请选择播放速度");
  if (typeof goal !== "number" || !Number.isInteger(goal) || goal < 1 || goal > 7) throw new Error("每周目标应为 1 到 7 天");
  const days = [...new Set([...(previous?.days ?? []), dateKey(now)])].sort().slice(-90);
  return { from: bars.from, to: bars.to, speed, goal, days, at: now.getTime() };
}

export function progress(p: Practice, now = new Date()) {
  const monday = new Date(now);
  monday.setDate(now.getDate() - (now.getDay() + 6) % 7);
  const start = dateKey(monday), today = dateKey(now);
  const count = p.days.filter((day) => day >= start && day <= today).length;
  return { ...p, count, today: p.days.includes(today) };
}

export function practiceNote(p?: Practice) {
  if (!p) return "";
  const { count, today } = progress(p);
  return `; practice: last ${dateKey(new Date(p.at))}, bars ${p.from}-${p.to}, ${p.speed}x, this week ${count}/${p.goal} days, today ${today ? "logged" : "not logged"}`;
}
