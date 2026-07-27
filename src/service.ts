import { TelegramApi } from "./api.ts";
import { BindingStore } from "./store.ts";
import type { InstanceRegistration, TelegramConfig, TopicBinding } from "./types.ts";

export class PiTelegramService {
  constructor(readonly config: TelegramConfig, readonly api: TelegramApi, readonly store: BindingStore) {}

  async register(instanceId: string, baseName: string, qualifier?: string): Promise<InstanceRegistration> {
    const result = await this.store.register(instanceId, baseName, qualifier);
    return result.registration;
  }

  async ensureTopic(instanceId: string): Promise<TopicBinding> {
    return this.store.provision(instanceId, async (registration) => {
      await this.api.requirePrivateTopics(); const topic = await this.api.createTopic(this.config.privateChatId, registration.name);
      return { chatId: this.config.privateChatId, threadId: topic.message_thread_id };
    });
  }

  async markOffline(instanceId: string): Promise<void> {
    await this.store.setOnline(instanceId, false);
  }
}
