import type { TelegramTarget, TelegramUpdate } from "./types.ts";
import { splitRichMarkdown } from "./rich.ts";

export interface BotIdentity {
  id: number;
  username?: string;
  has_topics_enabled?: boolean;
  allows_users_to_create_topics?: boolean;
}

interface ApiEnvelope<T> { ok: boolean; result?: T; error_code?: number; description?: string; parameters?: { retry_after?: number } }

export class TelegramApiError extends Error {
  constructor(public readonly method: string, public readonly code: number | undefined, message: string) {
    super(`Telegram ${method} failed${code ? ` (${code})` : ""}: ${message}`);
  }
}

export class TelegramApi {
  constructor(
    private readonly token: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly baseUrl = "https://api.telegram.org",
  ) {}

  async call<T>(method: string, body: Record<string, unknown> = {}): Promise<T> {
    const response = await this.fetcher(`${this.baseUrl}/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    let envelope: ApiEnvelope<T>;
    try { envelope = await response.json() as ApiEnvelope<T>; }
    catch { throw new TelegramApiError(method, response.status, "invalid JSON response"); }
    if (!response.ok || !envelope.ok || envelope.result === undefined) {
      throw new TelegramApiError(method, envelope.error_code ?? response.status, envelope.description ?? "unknown error");
    }
    return envelope.result;
  }

  getMe(): Promise<BotIdentity> { return this.call("getMe"); }

  getUpdates(offset?: number, timeout = 25): Promise<TelegramUpdate[]> {
    return this.call("getUpdates", { ...(offset === undefined ? {} : { offset }), timeout, allowed_updates: ["message"] });
  }

  async requirePrivateTopics(): Promise<BotIdentity> {
    const bot = await this.getMe();
    if (bot.has_topics_enabled !== true) {
      throw new Error("Private topics are disabled for this bot; enable Topics in the @BotFather Mini App");
    }
    return bot;
  }

  async createTopic(chatId: number, name: string): Promise<{ message_thread_id: number; name: string }> {
    const topic = await this.call<{ message_thread_id: number; name: string }>("createForumTopic", { chat_id: chatId, name });
    if (!Number.isSafeInteger(topic.message_thread_id) || topic.message_thread_id <= 0) throw new Error("Telegram returned an invalid topic id");
    return topic;
  }

  sendRichMarkdown(target: TelegramTarget, markdown: string): Promise<{ message_id: number }> {
    if (!markdown.trim()) throw new Error("Rich message must be non-empty");
    return this.call("sendRichMessage", {
      chat_id: target.chatId,
      message_thread_id: target.threadId,
      rich_message: { markdown, skip_entity_detection: true },
    });
  }

  async sendRichMarkdownChunks(target: TelegramTarget, markdown: string): Promise<Array<{ message_id: number }>> {
    const chunks = splitRichMarkdown(markdown);
    if (!chunks.length) throw new Error("Rich message must be non-empty");
    const sent: Array<{ message_id: number }> = [];
    for (const chunk of chunks) sent.push(await this.sendRichMarkdown(target, chunk));
    return sent;
  }

  setCommands(): Promise<true> {
    return this.call("setMyCommands", { commands: [
      { command: "status", description: "Show this Pi instance status" },
      { command: "mute", description: "Toggle notifications for this topic" },
    ] });
  }
}
