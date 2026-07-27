import { setTimeout as sleep } from "node:timers/promises";
import { encode, HUB_PROTOCOL_VERSION, type HubServerFrame } from "./protocol.ts";
import type { TelegramMessage, TopicBinding } from "./types.ts";

export class TelegramHubClient {
  private stopped = false;
  private socket?: WebSocket;
  private binding?: TopicBinding;
  constructor(private readonly url: string, private readonly secret: string, private readonly instanceId: string, private readonly onMessage: (message: TelegramMessage) => void | Promise<void>, private readonly onError: (error: unknown) => void = () => undefined) {}

  start(): void { this.stopped = false; void this.connect(0); }
  stop(): void { this.stopped = true; this.socket?.close(); this.socket = undefined; }
  register(binding: TopicBinding): void { this.binding = binding; this.sendRegistration(); }

  private async connect(attempt: number): Promise<void> {
    if (this.stopped) return;
    try {
      const socket = new WebSocket(this.url); this.socket = socket;
      socket.onopen = () => this.sendRegistration();
      socket.onmessage = (event) => { void this.receive(event.data, socket); };
      socket.onerror = () => undefined;
      socket.onclose = () => { if (!this.stopped && this.socket === socket) void this.reconnect(attempt + 1); };
    } catch (error) { this.onError(error); await this.reconnect(attempt + 1); }
  }
  private async reconnect(attempt: number): Promise<void> { await sleep(Math.min(30_000, 250 * 2 ** Math.min(attempt, 7))); await this.connect(attempt + 1); }
  private sendRegistration(): void {
    if (!this.binding || this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(encode({ version: HUB_PROTOCOL_VERSION, type: "register", secret: this.secret, instanceId: this.instanceId, chatId: this.binding.chatId, threadId: this.binding.threadId }));
  }
  private async receive(value: unknown, socket: WebSocket): Promise<void> {
    if (typeof value !== "string") return;
    try {
      const frame = JSON.parse(value) as HubServerFrame;
      if (frame.version === HUB_PROTOCOL_VERSION && frame.type === "message") { await this.onMessage(frame.message); socket.send(encode({ version: HUB_PROTOCOL_VERSION, type: "ack", secret: this.secret, updateId: frame.updateId })); }
      else if (frame.version === HUB_PROTOCOL_VERSION && frame.type === "error") this.onError(new Error(`Telegram hub ${frame.code}`));
    } catch { this.onError(new Error("Telegram hub sent invalid JSON")); }
  }
}
