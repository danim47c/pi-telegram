import { TelegramApi } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { PiTelegramService } from "../src/service.ts";
import { BindingStore } from "../src/store.ts";

const config = await loadConfig();
const api = new TelegramApi(config.botToken);
const bot = await api.getMe();

console.log(JSON.stringify({
  botId: bot.id,
  username: bot.username,
  hasTopicsEnabled: bot.has_topics_enabled === true,
  allowsUsersToCreateTopics: bot.allows_users_to_create_topics === true,
}, null, 2));

if (!process.argv.includes("--create")) process.exit(0);

const service = new PiTelegramService(config, api, new BindingStore(config.dataDir));
const binding = await service.provision("smoke:local", "Pi Telegram · Smoke");
const sent = await api.sendRichMarkdown(binding, [
  "# pi-telegram connected",
  "",
  "| Capability | Result |",
  "|---|---|",
  "| Private topic | ✅ |",
  "| Rich Message | ✅ |",
  "",
  "```ts",
  'pi.sendUserMessage("Hello from Telegram");',
  "```",
].join("\n"));

console.log(JSON.stringify({ created: true, threadId: binding.threadId, messageId: sent.message_id }, null, 2));
