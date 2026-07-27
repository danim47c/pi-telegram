import { chmod, mkdir, open, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { TelegramApi } from "./api.ts";
import { RuntimeStateStore } from "./runtime-state.ts";
import { encode, parseClientFrame, type HubClientFrame } from "./protocol.ts";
import type { TelegramHubConfig, TelegramMessage } from "./types.ts";

type Connection = { send(data: string): void; close(code?: number, reason?: string): void };
type Route = { connection: Connection; instanceId: string };

export class TelegramHub {
  private readonly routes = new Map<string, Route>();
  private readonly connections = new Map<Connection, Set<string>>();
  private stopped = false;
  private lockPath = "";
  private lockNonce = crypto.randomUUID();

  constructor(private readonly config: TelegramHubConfig, private readonly api = new TelegramApi(config.botToken), private readonly state = new RuntimeStateStore(config.dataDir)) {}

  async start(): Promise<{ port: number; stop(): Promise<void> }> {
    await this.acquireLock();
    const server = Bun.serve({ hostname: this.config.hubHost, port: this.config.hubPort, fetch: (request, bunServer) => {
      if (bunServer.upgrade(request)) return undefined;
      return new Response("Telegram hub", { status: 426 });
    }, websocket: {
      open: (socket) => { this.connections.set(socket, new Set()); },
      message: (socket, data) => this.receive(socket, data),
      close: (socket) => this.remove(socket),
    } });
    void this.poll();
    return { port: server.port!, stop: async () => { this.stopped = true; server.stop(true); await this.releaseLock(); } };
  }

  private receive(connection: Connection, data: unknown): void {
    const frame = parseClientFrame(data);
    if (!frame) { connection.send(encode({ version: 1, type: "error", code: "invalid-frame" })); return; }
    if (frame.type === "register") {
      if (frame.secret !== this.config.hubSecret) { connection.send(encode({ version: 1, type: "error", code: "unauthorized" })); connection.close(1008, "unauthorized"); return; }
      const key = this.key(frame); this.routes.set(key, { connection, instanceId: frame.instanceId }); this.connections.get(connection)?.add(key);
      connection.send(encode({ version: 1, type: "ready" })); void this.replay(frame.chatId, frame.threadId); return;
    }
    if (frame.type === "ack") { if (frame.secret === this.config.hubSecret) void this.state.acknowledgeUpdate(frame.updateId); return; }
    const key = this.key(frame); if (frame.secret !== this.config.hubSecret) return; if (this.routes.get(key)?.connection === connection) this.routes.delete(key); this.connections.get(connection)?.delete(key);
  }

  private async poll(): Promise<void> {
    let offset = await this.state.nextUpdateId();
    if (!await this.state.initialized()) {
      try {
        const latest = await this.api.getUpdates(-1, 0);
        offset = latest.length ? Math.max(...latest.map((update) => update.update_id)) + 1 : 0;
        await this.state.initialize(offset);
      } catch (error) { console.error("telegram hub initialization failed:", error instanceof Error ? error.message : String(error)); return; }
    }
    while (!this.stopped) {
      try {
        for (const update of await this.api.getUpdates(offset)) {
          offset = Math.max(offset, update.update_id + 1);
          if (update.message) { await this.state.queueUpdate(update, offset); this.forward(update.update_id, update.message); }
          else await this.state.advanceUpdateId(offset);
        }
      } catch (error) {
        if (!this.stopped) console.error("telegram hub poll failed:", error instanceof Error ? error.message : String(error));
        await sleep(1_000);
      }
    }
  }

  private forward(updateId: number, message: TelegramMessage): void {
    const threadId = message.message_thread_id;
    if (!threadId) return;
    const route = this.routes.get(`${message.chat.id}:${threadId}`);
    if (route) route.connection.send(encode({ version: 1, type: "message", updateId, message }));
  }
  private async replay(chatId: number, threadId: number): Promise<void> { for (const update of await this.state.pendingUpdates()) if (update.message?.chat.id === chatId && update.message.message_thread_id === threadId) this.forward(update.update_id, update.message); }
  private key(frame: { chatId: number; threadId: number }): string { return `${frame.chatId}:${frame.threadId}`; }
  private remove(connection: Connection): void { for (const key of this.connections.get(connection) ?? []) if (this.routes.get(key)?.connection === connection) this.routes.delete(key); this.connections.delete(connection); }
  private async acquireLock(): Promise<void> {
    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 }); await chmod(this.config.dataDir, 0o700); this.lockPath = join(this.config.dataDir, "hub.lock");
    try { const handle = await open(this.lockPath, "wx", 0o600); await handle.writeFile(JSON.stringify({ pid: process.pid, nonce: this.lockNonce })); await handle.close(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const owner = JSON.parse(await readFile(this.lockPath, "utf8")) as { pid?: unknown };
        if (!Number.isSafeInteger(owner.pid)) throw new Error("invalid lock owner");
        process.kill(owner.pid as number, 0);
      } catch {
        await rm(this.lockPath, { force: true }); return this.acquireLock();
      }
      throw new Error(`Another Telegram hub is running (${this.lockPath})`);
    }
  }
  private async releaseLock(): Promise<void> { try { if (JSON.parse(await readFile(this.lockPath, "utf8")).nonce === this.lockNonce) await rm(this.lockPath, { force: true }); } catch { /* already removed */ } }
}
