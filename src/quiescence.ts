import { createHash } from "node:crypto";

export interface QuiescenceSnapshot { idle: boolean; pendingMessages: boolean; externalWork?: boolean }
export interface QuiescenceDelivery { text: string; fingerprint: string }

export class QuiescenceGate {
  private candidate?: { text: string; fingerprint: string };
  private generation = 0;
  private settled = false;
  private readonly activeSubagents = new Set<string>();
  agentStart(): void { this.generation++; this.settled = false; this.candidate = undefined; }
  assistantMessage(text: string): void {
    const normalized = text.trim(); if (!normalized) return;
    this.candidate = { text: normalized, fingerprint: createHash("sha256").update(`${this.generation}\0${normalized}`).digest("hex") };
  }
  agentEnd(): void { this.settled = false; }
  agentSettled(): void { this.settled = true; }
  subagentStarted(id: string): void { this.activeSubagents.add(id); }
  subagentComplete(id: string): void { this.activeSubagents.delete(id); }
  evaluate(snapshot: QuiescenceSnapshot, lastDelivered?: string): QuiescenceDelivery | undefined {
    if (!this.settled || !snapshot.idle || snapshot.pendingMessages || snapshot.externalWork || this.activeSubagents.size > 0 || !this.candidate) return undefined;
    if (this.candidate.fingerprint === lastDelivered) return undefined;
    return this.candidate;
  }
}
