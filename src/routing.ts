import type { TelegramConfig, TelegramMessage, TopicBinding } from "./types.ts";

export type InboundRoute =
  | { kind: "ignore"; reason: string }
  | { kind: "command"; command: "status" | "mute"; binding: TopicBinding }
  | { kind: "prompt"; text: string; binding: TopicBinding };

function commandFrom(message: TelegramMessage): string | undefined {
  if (!message.text) return undefined;
  const entity = message.entities?.find((item) => item.type === "bot_command" && item.offset === 0);
  if (!entity) return undefined;
  return message.text.slice(0, entity.length).split("@")[0]?.toLowerCase();
}

export function routeMessage(config: TelegramConfig, bindings: TopicBinding[], message: TelegramMessage): InboundRoute {
  if (message.chat.type !== "private") return { kind: "ignore", reason: "chat is not private" };
  if (message.chat.id !== config.privateChatId) return { kind: "ignore", reason: "chat is not authorized" };
  if (message.from?.id !== config.ownerUserId || message.from.is_bot) return { kind: "ignore", reason: "sender is not authorized" };
  if (!message.is_topic_message || !message.message_thread_id) return { kind: "ignore", reason: "message is not in a topic" };
  const binding = bindings.find((item) => item.chatId === message.chat.id && item.threadId === message.message_thread_id);
  if (!binding) return { kind: "ignore", reason: "topic is not bound" };
  const command = commandFrom(message);
  if (command === "/status") return { kind: "command", command: "status", binding };
  if (command === "/mute") return { kind: "command", command: "mute", binding };
  if (command) return { kind: "ignore", reason: "unsupported command" };
  const text = message.text?.trim();
  return text ? { kind: "prompt", text, binding } : { kind: "ignore", reason: "empty message" };
}

export function renderStatus(binding: TopicBinding): string {
  return [
    "## Pi status",
    "",
    "| Field | Value |",
    "|---|---|",
    `| Instance | \`${binding.name.replaceAll("`", "")}\` |`,
    `| State | ${binding.online ? "Online" : "Offline"} |`,
    `| Notifications | ${binding.muted ? "Muted" : "Enabled"} |`,
  ].join("\n");
}
