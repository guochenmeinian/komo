import { launchHindsight } from "../src/surfaces/desktop/hindsight.ts";
const server = launchHindsight(process.env.KOMO_HS_TEST === "1");
for (const sig of ["SIGTERM","SIGINT"]) process.on(sig, () => server.kill(sig));
server.on("exit", code => { process.exitCode = code ?? 1; });
