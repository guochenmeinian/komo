/** 桌面上的曲谱：曲库、给界面的操作，以及歌和对话的对应关系。 */
import { extname, join } from "node:path";
import { Codex } from "../../music/codex.js";
import * as media from "../../music/media.js";
import { analyzeVideo } from "../../music/analysis.js";
import { Studio, type Bars } from "../../music/studio.js";
import { openSong, songTools, stopWaiting } from "../../music/tools.js";
import type { App, AppOptions } from "../../runtime/app.js";

import { videoFetch } from "../../music/video-fetch.js";
import { BackingTasks } from "../../music/backing-task.js";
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
export const mediaExtensions = [...media.VIDEO_EXTENSIONS, ...media.AUDIO_EXTENSIONS];
export const isMedia = (path: string) => mediaExtensions.includes(extname(path).slice(1).toLowerCase());

export function openSongs(userData: string) {
  const codex = new Codex(userData);
  const studio = new Studio(join(userData, "songs"), { ask: codex.ask, media, analyze: analyzeVideo });
  const tasks = new BackingTasks(join(userData,"backing-tasks"), studio);
  const desk = musicDesk(tasks);
  const music: AppOptions["music"] = { task: session => tasks.current(session), tools: (sessionId,cwd) => [videoFetch(tasks,sessionId,cwd), ...songTools({ studio, sessionId }), ...desk.tools(sessionId)], open: (sessionId) => openSong(studio, sessionId), heard: (sessionId) => stopWaiting(studio, sessionId) };
  return {
    studio, music, desk, tasks,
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
    songView: (id: unknown) => studio.view(text(id, "歌曲编号")),
    songAdd: (url: unknown, sessionId: unknown) => studio.add({ url: text(url, "链接") }, app.getSession(text(sessionId, "会话编号")).id),
    songAddFile: (path: unknown, sessionId: unknown) => studio.add({ path: text(path, "视频") }, app.getSession(text(sessionId, "会话编号")).id),
    songRetry: (id: unknown) => studio.retry(text(id, "歌曲编号")),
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
