import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { InstanceRegistration, TopicBinding } from "./types.ts";
import { isTopicBinding } from "./types.ts";
import { withFileLock } from "./file-lock.ts";

interface BindingFile { version: 2; bindings: Record<string, InstanceRegistration> }

function allocatedName(baseName: string, qualifier: string | undefined, slot: number): string {
  const qualified = qualifier ? `${baseName} · ${qualifier}` : baseName;
  if (slot === 1) return qualified.slice(0, 128);
  const suffix = ` · ${slot}`;
  return `${qualified.slice(0, 128 - suffix.length)}${suffix}`;
}

export class BindingStore {
  readonly path: string;
  private readonly lockPath: string;
  constructor(dataDir: string) { this.path = join(dataDir, "bindings.json"); this.lockPath = join(dataDir, "bindings.lock"); }

  private async read(): Promise<BindingFile> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as { version?: number; bindings?: Record<string, InstanceRegistration> };
      if ((parsed.version !== 1 && parsed.version !== 2) || typeof parsed.bindings !== "object") throw new Error("unsupported bindings file");
      const bindings = parsed.bindings;
      const slots = new Map<string, Set<number>>();
      for (const binding of Object.values(bindings)) {
        binding.baseName ??= binding.name.replace(/ · offline$/, "");
        const allocationKey = `${binding.baseName}\0${binding.qualifier ?? ""}`;
        const used = slots.get(allocationKey) ?? new Set<number>(); slots.set(allocationKey, used);
        let slot = parsed.version === 2 && binding.slot && !used.has(binding.slot) ? binding.slot : 1;
        while (used.has(slot)) slot++;
        binding.slot = slot; binding.name = allocatedName(binding.baseName, binding.qualifier, slot); used.add(slot);
      }
      return { version: 2, bindings };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 2, bindings: {} };
      throw error;
    }
  }

  private async write(data: BindingFile): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 }); await chmod(dirname(this.path), 0o700);
    const tmp = `${this.path}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 }); await rename(tmp, this.path); await chmod(this.path, 0o600);
  }

  async get(instanceId: string): Promise<InstanceRegistration | undefined> { return (await this.read()).bindings[instanceId]; }
  async list(): Promise<TopicBinding[]> { return Object.values((await this.read()).bindings).filter(isTopicBinding); }
  async listRegistrations(): Promise<InstanceRegistration[]> { return Object.values((await this.read()).bindings); }

  async register(instanceId: string, baseName: string, qualifier?: string): Promise<{ registration: InstanceRegistration; rename?: TopicBinding }> {
    return this.mutate((data) => {
      const current = data.bindings[instanceId];
      if (current && isTopicBinding(current)) {
        const next = { ...current, online: true, updatedAt: new Date().toISOString() };
        data.bindings[instanceId] = next; return { registration: next };
      }
      if (current && current.baseName === baseName && current.qualifier === qualifier) {
        const next = { ...current, online: true, updatedAt: new Date().toISOString() }; data.bindings[instanceId] = next;
        return { registration: next, rename: isTopicBinding(next) ? next : undefined };
      }
      const used = new Set(Object.values(data.bindings).filter((item) => item.instanceId !== instanceId && item.baseName === baseName && item.qualifier === qualifier).map((item) => item.slot));
      let slot = 1; while (used.has(slot)) slot++;
      const next: InstanceRegistration = {
        ...(current ?? {}), instanceId, baseName, qualifier, slot, name: allocatedName(baseName, qualifier, slot),
        muted: current?.muted ?? false, online: true, updatedAt: new Date().toISOString(),
      };
      data.bindings[instanceId] = next;
      return { registration: next, rename: current && isTopicBinding(next) ? next : undefined };
    });
  }

  async provision(instanceId: string, create: (registration: InstanceRegistration) => Promise<TelegramTargetResult>): Promise<TopicBinding> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    return withFileLock(this.lockPath, async () => {
      const data = await this.read(); const current = data.bindings[instanceId];
      if (!current) throw new Error(`Unknown instance: ${instanceId}`);
      if (isTopicBinding(current)) return current;
      const target = await create(current);
      const binding = { ...current, chatId: target.chatId, threadId: target.threadId, updatedAt: new Date().toISOString() } as TopicBinding;
      data.bindings[instanceId] = binding; await this.write(data); return binding;
    });
  }

  async toggleMute(instanceId: string): Promise<InstanceRegistration> {
    return this.mutate((data) => {
      const current = data.bindings[instanceId]; if (!current) throw new Error(`Unknown instance: ${instanceId}`);
      const next = { ...current, muted: !current.muted, updatedAt: new Date().toISOString() }; data.bindings[instanceId] = next; return next;
    });
  }

  async setOnline(instanceId: string, online: boolean): Promise<InstanceRegistration> {
    return this.mutate((data) => {
      const current = data.bindings[instanceId]; if (!current) throw new Error(`Unknown instance: ${instanceId}`);
      const next = { ...current, online, updatedAt: new Date().toISOString() }; data.bindings[instanceId] = next; return next;
    });
  }

  private async mutate<T>(change: (data: BindingFile) => T): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    return withFileLock(this.lockPath, async () => { const data = await this.read(); const result = change(data); await this.write(data); return result; });
  }
}

interface TelegramTargetResult { chatId: number; threadId: number }
