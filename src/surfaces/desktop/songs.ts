/** 桌面上的曲谱：曲库、给界面的操作，以及歌和对话的对应关系。 */
import { extname, join } from "node:path";
import { Codex } from "../../music/codex.js";
import * as media from "../../music/media.js";
import { analyzeVideo, Studio, type Bars } from "../../music/studio.js";
import { openSong, songTools, stopWaiting } from "../../music/tools.js";
import type { App, AppOptions } from "../../runtime/app.js";
import type { Conversations } from "../conversations.js";

export type SongEvent = { type: "change"; id: string } | { type: "open"; id: string; sessionId: string } | { type: "loop"; id: string; bars: Bars };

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
  const music: AppOptions["music"] = { tools: (sessionId) => songTools({ studio, sessionId }), open: (sessionId) => openSong(studio, sessionId), heard: (sessionId) => stopWaiting(studio, sessionId) };
  return {
    studio, music,
    on(listener: (event: SongEvent) => void) {
      studio.on("change", (id: string) => listener({ type: "change", id }));
      studio.on("open", (id: string, sessionId: string) => listener({ type: "open", id, sessionId }));
      studio.on("loop", (id: string, bars: Bars) => listener({ type: "loop", id, bars }));
    },
    close() { studio.close(); codex.close(); },
  };
}

export function songActions(studio: Studio, app: App, conversations: Conversations) {
  return {
    songs: () => studio.list(),
    songView: (id: unknown) => studio.view(text(id, "歌曲编号")),
    songAdd: (url: unknown, sessionId: unknown) => studio.add({ url: text(url, "链接") }, app.getSession(text(sessionId, "会话编号")).id),
    songAddFile: (path: unknown, sessionId: unknown) => studio.add({ path: text(path, "视频") }, app.getSession(text(sessionId, "会话编号")).id),
    songRetry: (id: unknown) => studio.retry(text(id, "歌曲编号")),
    songRedo: (id: unknown) => studio.redo(text(id, "歌曲编号")),
    songEditNote: (id: unknown, note: unknown, change: unknown) => studio.editNote(text(id, "歌曲编号"), Number(note), change as { fret?: number; string?: number } | null),
    songUndo: (id: unknown) => studio.undoEdit(text(id, "歌曲编号")),
    songShown: (sessionId: unknown, id: unknown, bars: unknown) => studio.show(text(sessionId, "会话编号"), id === null ? null : text(id, "歌曲编号"), barsOf(bars)),
    /** 打开一首歌，同时回到聊它的那段对话；那段对话没了就用一段新的 */
    songOpen(value: unknown) {
      const id = text(value, "歌曲编号"), song = studio.get(id);
      if (!song) throw new Error("没有这首歌");
      const known = song.sessionId && (song.sessionId === conversations.selectedId || app.store.list().some((s) => s.id === song.sessionId));
      if (known) { if (song.sessionId !== conversations.selectedId) conversations.openSession(song.sessionId!); }
      else {
        if (app.getSession(conversations.selectedId).messageCount) conversations.newSession();
        studio.link(id, conversations.selectedId);
      }
      return conversations.selectedId;
    },
  };
}
