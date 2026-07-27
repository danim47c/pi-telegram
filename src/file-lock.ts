import { open, readFile, rm, stat } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export async function withFileLock<T>(path: string, action: () => Promise<T>, timeoutMs = 5_000): Promise<T> {
  const nonce = crypto.randomUUID(); const started = Date.now();
  for (;;) {
    try {
      const handle = await open(path, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, nonce })); await handle.close(); break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let reclaim = false;
      try {
        const owner = JSON.parse(await readFile(path, "utf8")) as { pid?: unknown };
        if (!Number.isSafeInteger(owner.pid)) reclaim = true;
        else try { process.kill(owner.pid as number, 0); } catch { reclaim = true; }
      } catch {
        try { reclaim = Date.now() - (await stat(path)).mtimeMs > timeoutMs; }
        catch { continue; }
      }
      if (reclaim) { await rm(path, { force: true }); continue; }
      if (Date.now() - started >= timeoutMs) throw new Error(`Timed out acquiring local lock: ${path}`);
      await sleep(20);
    }
  }
  try { return await action(); }
  finally {
    try {
      const owner = JSON.parse(await readFile(path, "utf8")) as { nonce?: unknown };
      if (owner.nonce === nonce) await rm(path, { force: true });
    } catch { /* Lock was already replaced or removed. */ }
  }
}
