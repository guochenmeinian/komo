/** 仓库和数据放在哪。所有「相对仓库根目录」的路径都从这里算，源码挪位置时只改这一处 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** 数据目录：KOMO_DATA_DIR，默认仓库里的 data/（不进 git） */
export const dataDir = (env: NodeJS.ProcessEnv = process.env) => (env.KOMO_DATA_DIR ? resolve(env.KOMO_DATA_DIR) : join(REPO, "data"));
