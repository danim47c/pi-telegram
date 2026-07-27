export interface TelegramTarget {
  chatId: number;
  threadId: number;
}

export interface TelegramConfig {
  botToken: string;
  ownerUserId: number;
  privateChatId: number;
  dataDir: string;
  hubUrl?: string;
  hubSecret?: string;
}

export interface TelegramUpdate { update_id: number; message?: TelegramMessage; }

export interface TelegramHubConfig extends TelegramConfig {
  hubHost: string;
  hubPort: number;
  hubSecret: string;
}

export interface InstanceRegistration {
  instanceId: string;
  baseName: string;
  qualifier?: string;
  slot: number;
  name: string;
  muted: boolean;
  online: boolean;
  updatedAt: string;
}

export type TopicBinding = InstanceRegistration & TelegramTarget;

export function isTopicBinding(value: InstanceRegistration): value is TopicBinding {
  const candidate = value as InstanceRegistration & Partial<TelegramTarget>;
  return Number.isSafeInteger(candidate.chatId) && candidate.chatId! > 0 && Number.isSafeInteger(candidate.threadId) && candidate.threadId! > 0;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  chat: { id: number; type: string };
  from?: { id: number; is_bot?: boolean };
  text?: string;
  entities?: Array<{ type: string; offset: number; length: number }>;
}
