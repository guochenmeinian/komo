/** 视频进来、音频和画面出去。只收 YouTube 链接和本地视频文件。 */
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Found } from "./search.js";
import { executable } from "../shared/executable.js";

export const MAX_SECONDS = 12 * 60;
export const AUDIO_EXTENSIONS = ["mp3", "m4a", "wav", "flac", "aac", "ogg"];
export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "mkv", "webm", "avi"];

/** 只认 YouTube 的单个视频，返回规范网址；其他一律 undefined */
export function youtubeUrl(text: string): string | undefined {
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`); } catch { return; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const id = host === "youtu.be" ? url.pathname.split("/")[1]
    : host === "youtube.com" ? url.searchParams.get("v") ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1] : undefined;
  return id && /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : undefined;
}

function run(command: string, args: string[], o: { signal?: AbortSignal; onBytes?: (chunk: Buffer) => void; onLine?: (line: string) => void } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], signal: o.signal });
    let out = "", err = "", rest = "";
    child.stdout.on("data", (b: Buffer) => {
      if (o.onBytes) return o.onBytes(b);
      out += b; rest += b;
      const lines = rest.split("\n"); rest = lines.pop()!;
      for (const l of lines) o.onLine?.(l);
    });
    child.stderr.on("data", (b: Buffer) => { err = (err + b).slice(-4000); });
    child.on("error", (e: NodeJS.ErrnoException) => reject(e.code === "ENOENT" ? new Error(`没有找到 ${command}，请先安装：brew install ${command}`) : e));
    child.on("close", (code) => code === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").at(-1) || `${command} 失败`)));
  });
}

interface Probe { format?:string; duration: number; audio?: string; video?: string }
export async function probe(file: string, signal?:AbortSignal, downloaded=false): Promise<Probe> {
  const info = JSON.parse(await run("ffprobe", ["-v", "error", ...(downloaded ? ["-protocol_whitelist","file","-format_whitelist","mov,matroska,avi"] : []), "-show_entries", "format=format_name,duration:stream=codec_type,codec_name:stream_disposition=attached_pic", "-of", "json", file],{signal}));
  const find = (type: string) => info.streams?.find((s: any) => s.codec_type === type && !s.disposition?.attached_pic)?.codec_name;
  return { format:info.format?.format_name, duration: Number(info.format?.duration) || 0, audio: find("audio"), video: find("video") };
}

function check(p: Probe, audioOnly = false) {
  if (!audioOnly && !p.video) throw new Error("这个文件里没有画面，请给视频文件");
  if (!p.audio) throw new Error("这个视频没有声音，扒不了谱");
  if (p.duration > MAX_SECONDS) throw new Error(`视频有 ${Math.round(p.duration / 60)} 分钟，目前最长支持 ${MAX_SECONDS / 60} 分钟`);
}

/**
 * YouTube 常改，装了很久的 yt-dlp 会下不动：有 uvx 就用它拿来的版本。
 * 双击打开时 uvx 会挑中系统自带的 Python 3.9，那上面只有旧版，所以写明要新的
 */
let cached: Promise<boolean> | undefined;
async function ytdlp(args: string[], o: Parameters<typeof run>[2]) {
  if (executable("uvx")) {
    const tool = ["--python", ">=3.11", "yt-dlp[default]"];
    // 先探测本机缓存。首次安装仍可联网，已有工具不用每次等包索引。
    cached ??= run("uvx", ["--offline", ...tool, "--version"], { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
    const offline = await cached;
    o?.signal?.throwIfAborted();
    if (!offline && executable("yt-dlp")) return run("yt-dlp", args, o);
    const result = await run("uvx", [...(offline ? ["--offline"] : []), ...tool, ...args], o);
    if (!offline) cached = Promise.resolve(true);
    return result;
  }
  if (executable("yt-dlp")) return run("yt-dlp", args, o);
  throw new Error("用 YouTube 需要 yt-dlp，请先安装：brew install yt-dlp");
}

/** 搜 YouTube；只要单个视频，直播和频道不要 */
export async function search(query: string, signal?: AbortSignal): Promise<Found[]> {
  const out = JSON.parse(await ytdlp(["--ignore-config", "--no-warnings", "--socket-timeout", "6", "--retries", "1", "--extractor-retries", "1", "--flat-playlist", "-J", "--", `ytsearch15:${query}`], { signal }));
  return (out.entries ?? []).flatMap((e: any) => {
    const url = e?.id && e.live_status !== "is_live" && e.live_status !== "is_upcoming" && youtubeUrl(`https://www.youtube.com/watch?v=${e.id}`);
    return url ? [{ url, title: String(e.title ?? ""), channel: String(e.channel ?? e.uploader ?? ""), duration: e.duration ?? undefined, views: e.view_count ?? undefined, verified: !!e.channel_is_verified }] : [];
  });
}

export async function download(url: string, dir: string, onProgress: (percent: number) => void, signal?: AbortSignal): Promise<string> {
  const args = ["--no-playlist", "--no-warnings", "--newline", "--no-simulate", "--ignore-config",
    "--match-filters", `duration<=${MAX_SECONDS} & !is_live`, "--print", "title", "--progress", "--progress-template", "download:%(progress._percent_str)s",
    ...(executable("node") ? ["--js-runtimes", "node"] : []),
    "-f", "bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/b[height<=720]/bv*[height<=720]+ba/b", "--merge-output-format", "mp4", "-o", join(dir, "source.%(ext)s"), "--", url];
  let title = "";
  const onLine = (line: string) => {
    const percent = /^\s*([\d.]+)%\s*$/.exec(line);
    if (percent) onProgress(Number(percent[1])); else if (line.trim()) title ||= line.trim();
  };
  await ytdlp(args, { signal, onLine });
  const file = (await readdir(dir)).find((f) => /^source\.(mp4|mkv|webm)$/.test(f));
  if (!file) throw new Error(`没有下载到视频：可能超过 ${MAX_SECONDS / 60} 分钟、是直播，或者不公开`);
  await toPlayable(join(dir, file), dir, signal);
  await rm(join(dir, file), { force: true });
  return title;
}

export async function importFile(path: string, dir: string, signal?: AbortSignal) {
  await toPlayable(path, dir, signal, AUDIO_EXTENSIONS.includes(path.split(".").pop()!.toLowerCase()));
}

/** 统一成界面能放的 video.mp4；编码本来就能放的只换封装，不重新压 */
async function toPlayable(from: string, dir: string, signal?: AbortSignal, audioOnly = false) {
  const p = await probe(from).catch(() => { throw new Error("打不开这个媒体文件"); });
  check(p, audioOnly);
  const to = join(dir, "video.mp4"), part = join(dir, "part.mp4");
  if (audioOnly) {
    await run("ffmpeg", ["-v", "error", "-y", "-i", from, "-map", "0:a:0", "-vn",
      "-c:a", p.audio === "aac" ? "copy" : "aac", "-movflags", "+faststart", part], { signal });
  } else if (/\.mp4$/i.test(from) && p.video === "h264" && p.audio === "aac") await copyFile(from, part, constants.COPYFILE_FICLONE);
  else await run("ffmpeg", ["-v", "error", "-y", "-i", from, "-map", "0:V:0", "-map", "0:a:0",
    ...(["h264", "vp9", "av1"].includes(p.video!) ? ["-c:v", "copy"] : ["-vf", "scale=-2:'min(720,ih)'", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"]),
    ...(p.audio === "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"]), "-movflags", "+faststart", part], { signal });
  await rename(part, to);
}

export const cutAudio = (video: string, to: string, start?: number, end?: number, signal?: AbortSignal) =>
  run("ffmpeg", ["-v", "error", "-y", ...(start !== undefined ? ["-ss", String(start)] : []), ...(end !== undefined ? ["-to", String(end)] : []), "-i", video, "-vn", "-ac", "1", "-ar", "24000", to], { signal });

export async function grabFrames(video: string, dir: string, prefix: string, times: number[], signal?: AbortSignal) {
  const out: { time: number; path: string }[] = [];
  for (const [i, time] of times.entries()) {
    const path = join(dir, `${prefix}-${i}.jpg`);
    await run("ffmpeg", ["-v", "error", "-y", "-ss", time.toFixed(3), "-i", video, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "4", path], { signal }).then(() => out.push({ time, path }), (e) => { if (signal?.aborted) throw e; });
  }
  return out;
}

// Seek to sparse samples rather than decoding a full performance. A missing
// sample is inconclusive. Small differences from video compression are normal.
export async function staticCover(video: string, duration: number, signal?: AbortSignal) {
  if (!Number.isFinite(duration) || duration < 3) return false;
  let first: Buffer | undefined;
  for (const fraction of [.1, .5, .9, .3, .7, .95]) {
    const chunks: Buffer[] = [];
    await run("ffmpeg", ["-v", "error", "-ss", (fraction * duration).toFixed(3), "-i", video,
      "-an", "-frames:v", "1", "-vf", "scale=64:36,format=gray", "-f", "rawvideo", "pipe:1"],
    { signal, onBytes: chunk => chunks.push(chunk) });
    const frame = Buffer.concat(chunks);
    if (frame.length !== 64 * 36) return false;
    first ??= frame;
    let changed = 0;
    for (let i = 0; i < frame.length; i++) if (Math.abs(frame[i] - first[i]) > 6) changed++;
    if (changed > 10) return false;
  }
  return true;
}
