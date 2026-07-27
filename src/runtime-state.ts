import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "./file-lock.ts";
import type { TelegramUpdate } from "./types.ts";

interface RuntimeState { version: 1; initialized: boolean; nextUpdateId: number; delivered: Record<string, string>; pendingUpdates?: TelegramUpdate[] }

export class RuntimeStateStore {
  private readonly path: string;
  private readonly lockPath: string;
  constructor(private readonly dataDir: string) { this.path = join(dataDir, "state.json"); this.lockPath = join(dataDir, "state.lock"); }
  private async read(): Promise<RuntimeState> {
    try { return JSON.parse(await readFile(this.path, "utf8")) as RuntimeState; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, initialized: false, nextUpdateId: 0, delivered: {} };
      throw error;
    }
  }
  private async write(state: RuntimeState): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 }); await chmod(this.dataDir, 0o700);
    const temporary = `${this.path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.path); await chmod(this.path, 0o600);
  }
  async nextUpdateId(): Promise<number> { return (await this.read()).nextUpdateId; }
  async initialized(): Promise<boolean> { return (await this.read()).initialized === true; }
  async initialize(nextUpdateId: number): Promise<void> { await this.mutate((state) => { state.initialized = true; state.nextUpdateId = nextUpdateId; }); }
  async advanceUpdateId(nextUpdateId: number): Promise<void> { await this.mutate((state) => { if (nextUpdateId > state.nextUpdateId) state.nextUpdateId = nextUpdateId; }); }
  async queueUpdate(update: TelegramUpdate, nextUpdateId: number): Promise<void> { await this.mutate((state) => { state.pendingUpdates ??= []; if (!state.pendingUpdates.some((item) => item.update_id === update.update_id)) state.pendingUpdates.push(update); if (nextUpdateId > state.nextUpdateId) state.nextUpdateId = nextUpdateId; }); }
  async pendingUpdates(): Promise<TelegramUpdate[]> { return (await this.read()).pendingUpdates ?? []; }
  async acknowledgeUpdate(updateId: number): Promise<void> { await this.mutate((state) => { state.pendingUpdates = (state.pendingUpdates ?? []).filter((item) => item.update_id !== updateId); }); }
  async delivered(instanceId: string): Promise<string | undefined> { return (await this.read()).delivered[instanceId]; }
  async markDelivered(instanceId: string, fingerprint: string): Promise<void> { await this.mutate((state) => { state.delivered[instanceId] = fingerprint; }); }
  private async mutate(change: (state: RuntimeState) => void): Promise<void> {
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    await withFileLock(this.lockPath, async () => { const state = await this.read(); change(state); await this.write(state); });
  }
}
