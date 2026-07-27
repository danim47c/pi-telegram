import { homedir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { TelegramConfig, TelegramHubConfig } from "./types.ts";

interface TelegramConfigSource {
  botToken?: unknown;
  allowedUserId?: unknown;
  privateChatId?: unknown;
  hubUrl?: unknown;
  hubSecret?: unknown;
}

function positiveInteger(value: unknown, field: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${field} must be a positive safe integer`);
  return parsed;
}

export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<TelegramConfig> {
  const sourcePath = env.PI_TELEGRAM_CONFIG_SOURCE ?? join(homedir(), ".pi", "agent", "telegram.json");
  let source: TelegramConfigSource = {};
  try {
    source = JSON.parse(await readFile(sourcePath, "utf8")) as TelegramConfigSource;
  } catch (error) {
    if (!env.PI_TELEGRAM_BOT_TOKEN) throw new Error(`Unable to read Telegram configuration source: ${sourcePath}`, { cause: error });
  }

  const botToken = env.PI_TELEGRAM_BOT_TOKEN ?? source.botToken;
  if (typeof botToken !== "string" || !botToken.trim()) throw new Error("Telegram bot token is missing");
  const ownerUserId = positiveInteger(env.PI_TELEGRAM_OWNER_USER_ID ?? source.allowedUserId, "ownerUserId");
  const privateChatId = positiveInteger(env.PI_TELEGRAM_PRIVATE_CHAT_ID ?? source.privateChatId ?? ownerUserId, "privateChatId");
  const dataDir = env.PI_TELEGRAM_DATA_DIR ?? join(homedir(), ".pi", "agent", "pi-telegram");
  const hubUrl = env.PI_TELEGRAM_HUB_URL ?? source.hubUrl;
  const hubSecret = env.PI_TELEGRAM_HUB_SECRET ?? source.hubSecret;
  if (hubUrl !== undefined && (typeof hubUrl !== "string" || !hubUrl.trim())) throw new Error("hubUrl must be a non-empty WebSocket URL");
  if (hubSecret !== undefined && (typeof hubSecret !== "string" || !hubSecret)) throw new Error("hubSecret must be a non-empty string");
  return { botToken, ownerUserId, privateChatId, dataDir, ...(typeof hubUrl === "string" ? { hubUrl } : {}), ...(typeof hubSecret === "string" ? { hubSecret } : {}) };
}

export async function loadHubConfig(env: NodeJS.ProcessEnv = process.env): Promise<TelegramHubConfig> {
  const config = await loadConfig(env);
  const hubHost = env.PI_TELEGRAM_HUB_HOST ?? "127.0.0.1";
  const hubPort = positiveInteger(env.PI_TELEGRAM_HUB_PORT ?? 8787, "hubPort");
  const hubSecret = env.PI_TELEGRAM_HUB_SECRET ?? config.hubSecret;
  if (typeof hubSecret !== "string" || !hubSecret) throw new Error("PI_TELEGRAM_HUB_SECRET is required for the hub");
  return { ...config, hubHost, hubPort, hubSecret };
}
