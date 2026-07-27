import type { TelegramMessage } from "./types.ts";

export const HUB_PROTOCOL_VERSION = 1;
export type HubClientFrame =
  | { version: 1; type: "register"; secret: string; instanceId: string; chatId: number; threadId: number }
  | { version: 1; type: "unregister"; secret: string; instanceId: string; chatId: number; threadId: number }
  | { version: 1; type: "ack"; secret: string; updateId: number };
export type HubServerFrame =
  | { version: 1; type: "ready" }
  | { version: 1; type: "message"; updateId: number; message: TelegramMessage }
  | { version: 1; type: "error"; code: "unauthorized" | "invalid-frame" };

function positive(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function parse(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "string") return undefined;
  try { const frame = JSON.parse(value); return typeof frame === "object" && frame !== null ? frame as Record<string, unknown> : undefined; } catch { return undefined; }
}

export function parseClientFrame(value: unknown): HubClientFrame | undefined {
  const frame = parse(value);
  if (!frame || frame.version !== HUB_PROTOCOL_VERSION || typeof frame.type !== "string" || typeof frame.instanceId !== "string" || !frame.instanceId || !positive(frame.chatId) || !positive(frame.threadId)) return undefined;
  if (frame.type === "register" && typeof frame.secret === "string" && frame.secret) return frame as HubClientFrame;
  if ((frame.type === "unregister" || frame.type === "register") && typeof frame.secret === "string" && frame.secret) return frame as HubClientFrame;
  if (frame.type === "ack" && typeof frame.secret === "string" && frame.secret && positive(frame.updateId)) return frame as HubClientFrame;
  return undefined;
}

export function encode(frame: HubClientFrame | HubServerFrame): string { return JSON.stringify(frame); }
