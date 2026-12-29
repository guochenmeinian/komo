/** 桌面上的曲谱：曲库、给界面的操作，以及歌和对话的对应关系。 */
import { extname, join } from "node:path";
import { Codex } from "../../music/codex.js";
import * as media from "../../music/media.js";
import { analyzeVideo } from "../../music/analysis.js";
import { Studio, type Bars } from "../../music/studio.js";
import { openSong, songTools, stopWaiting } from "../../music/tools.js";
import type { App, AppOptions } from "../../runtime/app.js";

import { musicDesk, type DeskEvent } from "../../music/desk.js";

export type SongEvent = DeskEvent | { type: "change"; id: string } | { type: "open"; id: string; sessionId: string } | { type: "loop"; id: string; bars: Bars; sessionId: string };

const text = (value: unknown, label: string) => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`缺少${label}`);
  return value;
};
const barsOf = (value: unknown): Bars | undefined => {
  const { from, to } = (value ?? {}) as Record<string, unknown>;
  return Number.isInteger(from) && Number.isInteger(to) ? { from: from as number, to: to as number } : undefined;
};
export const isVideo = (path: string) => media.VIDEO_EXTENSIONS.includes(extname(path).slice(1).toLowerCase());

export function openSongs(userData: string) {
  const codex = new Codex(userData);
  const studio = new Studio(join(userData, "songs"), { ask: codex.ask, media, analyze: analyzeVideo });
  const desk = musicDesk();
  const music: AppOptions["music"] = { tools: (sessionId) => [...songTools({ studio, sessionId }), ...desk.tools(sessionId)], open: (sessionId) => openSong(studio, sessionId), heard: (sessionId) => stopWaiting(studio, sessionId) };
  return {
    studio, music, desk,
    on(listener: (event: SongEvent) => void) {
      desk.connect(listener);
      studio.on("change", (id: string) => listener({ type: "change", id }));
      studio.on("open", (id: string, sessionId: string) => listener({ type: "open", id, sessionId }));
      studio.on("loop", (id: string, bars: Bars, sessionId: string) => listener({ type: "loop", id, bars, sessionId }));
    },
    close() { desk.close(); studio.close(); codex.close(); },
  };
}

export function songActions(studio: Studio, app: App) {
  return {
    songs: () => studio.list(),
    songGoal: (id: unknown, goal: unknown) => studio.setGoal(text(id, "歌曲编号"), goal),
    songPractice(id: unknown, bars: unknown, speed: unknown, goal: unknown) {
      const range = barsOf(bars);
      if (bars !== null && !range) throw new Error("请先选择练习小节");
      studio.practice(text(id, "歌曲编号"), range ?? null, speed, goal);
    },
    songReminder(value: unknown, sessionId: unknown, time: unknown) {
      const id = text(value, "歌曲编号"), song = studio.get(id);
      if (!song) throw new Error("没有这首歌");
      const previous = app.scheduler.list().find((t) => t.practiceSongId === id);
      if (time === null) {
        if (previous) app.cancelTask(previous.id);
        return;
      }
      if (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("请选择提醒时间");
      const schedule = { type: "daily" as const, time };
      if (previous) app.scheduler.update(previous.id, { schedule, enabled: true });
      else {
        const session = app.getSession(text(sessionId, "会话编号"));
        session.persistDraft();
        app.scheduler.create({
          name: `练琴 · ${song.title}`, when: "schedule", schedule, practiceSongId: id,
          prompt: `用 song_list 查询曲谱 ${id} 的最新练习记录。简短提醒我练这首歌，写出歌名、上次小节、速度和本周进度。没有记录就只提醒练琴，不要猜测。今天已打卡则只总结进度。不要自动播放或修改曲谱。`,
          target: { sessionId: session.id, root: app.root, channel: app.channel, mode: "ask" },
        });
      }
      app.refresh();
    },
    songView: (id: unknown) => studio.view(text(id, "歌曲编号")),
    songAdd: (url: unknown, sessionId: unknown) => studio.add({ url: text(url, "链接") }, app.getSession(text(sessionId, "会话编号")).id),
    songAddFile: (path: unknown, sessionId: unknown) => studio.add({ path: text(path, "视频") }, app.getSession(text(sessionId, "会话编号")).id),
    songRetry: (id: unknown) => studio.retry(text(id, "歌曲编号")),
    songRedo: (id: unknown) => studio.redo(text(id, "歌曲编号")),
    songEditNote: (id: unknown, note: unknown, change: unknown) => studio.editNote(text(id, "歌曲编号"), Number(note), change as { fret?: number; string?: number } | null),
    songUndo: (id: unknown) => studio.undoEdit(text(id, "歌曲编号")),
    songShown: (sessionId: unknown, id: unknown, bars: unknown, position?: unknown) => {
      const { seconds, rate } = (position ?? {}) as Record<string, unknown>;
      const playback = typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
        && typeof rate === "number" && rate >= 0.25 && rate <= 2 ? { seconds, rate } : undefined;
      studio.show(text(sessionId, "会话编号"), id === null ? null : text(id, "歌曲编号"), barsOf(bars), playback);
    },
  };
}
