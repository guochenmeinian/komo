import { Worker } from "node:worker_threads";
import { decode, type Analysis } from "./audio.js";

/** ffmpeg 由父进程管理，取消时连同解码进程一起停。移交 PCM 缓冲区，避免复制长录音。 */
export async function analyzeVideo(video: string, signal: AbortSignal): Promise<Analysis> {
  signal.throwIfAborted();
  const samples = await decode(video, signal);
  return analyzeSamples(samples, signal);
}

export function analyzeSamples(samples: Float32Array<ArrayBuffer>, signal: AbortSignal): Promise<Analysis> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./analyze-worker.mjs", import.meta.url), {
      workerData: samples, transferList: [samples.buffer], execArgv: [],
    });
    const abort = () => { reject(signal.reason); void worker.terminate(); };
    signal.addEventListener("abort", abort, { once: true });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => {
      signal.removeEventListener("abort", abort);
      reject(new Error(`音频分析提前退出（${code}）`));
    });
  });
}
