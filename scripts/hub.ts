import { loadHubConfig } from "../src/config.ts";
import { TelegramHub } from "../src/hub.ts";

const config = await loadHubConfig();
const hub = new TelegramHub(config);
const running = await hub.start();
console.log(`Telegram hub listening on ${config.hubHost}:${config.hubPort}`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void running.stop());
