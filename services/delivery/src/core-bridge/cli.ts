/** Entrypoint for the WASLA CORE bridge process (CLM-0704 · ADR-077). Status: Active */
import { startCoreBridge } from "./main.js";

const handle = await startCoreBridge(process.env);
const stop = async () => {
  await handle.close();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
