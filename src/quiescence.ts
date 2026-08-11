import { createHash } from "node:crypto";

export interface QuiescenceSnapshot { idle: boolean; pendingMessages: boolean; externalWork?: boolean }
export interface QuiescenceDelivery { text: string; fingerprint: string }

export class QuiescenceGate {
  private candidate?: { text: string; fingerprint: string };
  private generation = 0;
  private settled = false;
  private readonly activeSubagents = new Set<string>();
  private compactionDepth = 0;

  /**
   * Invalidate the gate's current candidate and bump the generation used to
   * build fingerprints. Called on `agent_start`, compaction boundaries and any
   * other event that makes a pending candidate unsafe to deliver.
   */
  bumpGeneration(): number {
    this.generation += 1;
    this.settled = false;
    this.candidate = undefined;
    return this.generation;
  }

  /** Reset all session-scoped state when the extension is reused. */
  reset(): void {
    this.activeSubagents.clear();
    this.compactionDepth = 0;
    this.bumpGeneration();
  }

  agentStart(): void { this.bumpGeneration(); }

  assistantMessage(text: string): void {
    if (this.compactionDepth > 0) return;
    const normalized = text.trim();
    if (!normalized) return;
    this.candidate = {
      text: normalized,
      fingerprint: createHash("sha256").update(`${this.generation}\0${normalized}`).digest("hex"),
    };
  }

  agentEnd(): void { this.settled = false; }
  agentSettled(): void { this.settled = true; }
  subagentStarted(id: string): void { this.activeSubagents.add(id); }
  subagentComplete(id: string): void { this.activeSubagents.delete(id); }

  /**
   * Begin a compaction window. While any compaction is in flight the gate MUST
   * NOT deliver anything, even if a candidate looks ready: a stale message
   * from before compaction is misleading and the post-compaction state is a
   * fresh assistant turn that will be delivered by its own `assistantMessage`
   * after the matching `compactionEnd`. Nested compactions increment the depth
   * so the gate only resumes once the outermost one finishes.
   */
  compactionBegin(): number {
    this.compactionDepth += 1;
    this.bumpGeneration();
    return this.compactionDepth;
  }

  /**
   * End a compaction window. Decrements the depth; only when it reaches zero
   * does the gate become willing to deliver again.
   */
  compactionEnd(): number {
    if (this.compactionDepth === 0) return 0;
    this.compactionDepth -= 1;
    return this.compactionDepth;
  }

  /** True while at least one compaction is in flight. */
  get isCompacting(): boolean { return this.compactionDepth > 0; }

  evaluate(snapshot: QuiescenceSnapshot, lastDelivered?: string): QuiescenceDelivery | undefined {
    if (this.compactionDepth > 0) return undefined;
    if (!this.settled || !snapshot.idle || snapshot.pendingMessages || snapshot.externalWork || this.activeSubagents.size > 0 || !this.candidate) return undefined;
    if (this.candidate.fingerprint === lastDelivered) return undefined;
    return this.candidate;
  }
}
