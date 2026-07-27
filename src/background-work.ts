interface Provider { listActiveWork(): ReadonlyArray<{ id: string; sessionId: string }>; reconcile?(context: { sessionId: string; nowMs: number }): void }
interface Registry { version: number; providers: Map<string, Provider> }

export function hasActiveBackgroundWork(sessionId: string | undefined): boolean {
  if (!sessionId) return true;
  const value = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("pi-subagents.background-work.v1")];
  if (value === undefined) return false;
  if (!value || typeof value !== "object" || !((value as Registry).providers instanceof Map)) return true;
  try {
    for (const provider of (value as Registry).providers.values()) {
      provider.reconcile?.({ sessionId, nowMs: Date.now() });
      if (provider.listActiveWork().some((item) => item.sessionId === sessionId)) return true;
    }
    return false;
  } catch { return true; }
}
