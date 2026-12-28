// Electron 主进程的 tsx 注册不会传给 Worker。
import { parentPort, workerData } from "node:worker_threads";
import { register } from "tsx/esm/api";
register();
const { analyze } = await import("./audio.ts");
parentPort.postMessage(analyze(workerData));
