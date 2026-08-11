import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { TelegramApi } from "./src/api.ts";
import { loadConfig } from "./src/config.ts";
import { TelegramHubClient } from "./src/hub-client.ts";
import { QuiescenceGate } from "./src/quiescence.ts";
import { RuntimeStateStore } from "./src/runtime-state.ts";
import { PiTelegramService } from "./src/service.ts";
import { BindingStore } from "./src/store.ts";
import { renderStatus, routeMessage } from "./src/routing.ts";
import { hasActiveBackgroundWork } from "./src/background-work.ts";
import { topicNameForCwd } from "./src/topic-name.ts";
import { herdrPanelName } from "./src/herdr.ts";

function assistantText(message: { role: string; content?: unknown }): string | undefined {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
  const text = message.content.flatMap((part) => typeof part === "object" && part !== null && (part as { type?: string }).type === "text" ? [(part as { text: string }).text] : []).join("\n").trim();
  return text || undefined;
}

export default function piTelegram(pi: ExtensionAPI): void {
  const gate = new QuiescenceGate(); let hub: TelegramHubClient | undefined; let generation = 0;
  let runtime: { service: PiTelegramService; state: RuntimeStateStore; instanceId: string } | undefined;
  const scheduleDelivery = (ctx: ExtensionContext) => {
    const current = ++generation;
    const isCurrent = () => current === generation && !gate.isCompacting;
    const sessionId = ctx.sessionManager.getSessionId() ?? undefined;
    const isQuiescentNow = () => isCurrent() && ctx.isIdle() && !ctx.hasPendingMessages() && !hasActiveBackgroundWork(sessionId);
    setTimeout(async () => {
      try {
        if (!isCurrent() || !runtime) return;
        const previous = await runtime.state.delivered(runtime.instanceId);
        if (!isQuiescentNow()) return;
        const delivery = gate.evaluate({ idle: true, pendingMessages: false, externalWork: false }, previous);
        const registration = await runtime.service.store.get(runtime.instanceId);
        if (!delivery || !registration || registration.muted || !isQuiescentNow()) return;
        const binding = await runtime.service.ensureTopic(runtime.instanceId);
        if (!isQuiescentNow()) return;
        hub?.register(binding);
        await runtime.service.api.sendRichMarkdownChunks(binding, delivery.text);
        if (isCurrent()) await runtime.state.markDelivered(runtime.instanceId, delivery.fingerprint);
      } catch (error) { console.error("pi-telegram delivery failed:", error instanceof Error ? error.message : String(error)); }
    }, 350);
  };
  pi.on("session_start", async (_event, ctx) => {
    generation++;
    gate.reset();
    try {
      const config = await loadConfig();
      if (!config.hubUrl || !config.hubSecret) throw new Error("PI_TELEGRAM_HUB_URL and PI_TELEGRAM_HUB_SECRET are required");
      const api = new TelegramApi(config.botToken); await api.requirePrivateTopics();
      const store = new BindingStore(config.dataDir); const state = new RuntimeStateStore(config.dataDir);
      const instanceId = process.env.PI_TELEGRAM_INSTANCE_ID ?? process.env.HERDR_PANE_ID;
      if (!instanceId) throw new Error("A stable instance identity is required; set PI_TELEGRAM_INSTANCE_ID or run Pi inside Herdr");
      const service = new PiTelegramService(config, api, store); await service.register(instanceId, topicNameForCwd(ctx.cwd), herdrPanelName()); runtime = { service, state, instanceId }; await api.setCommands();
      hub = new TelegramHubClient(config.hubUrl, config.hubSecret, instanceId, async (message) => {
        if (!runtime) return;
        const route = routeMessage(config, await runtime.service.store.list(), message);
        if (route.kind === "prompt") pi.sendUserMessage(route.text, ctx.isIdle() ? undefined : { deliverAs: "followUp" });
        else if (route.kind === "command") {
          if (route.command === "mute") { const registration = await runtime.service.store.toggleMute(route.binding.instanceId); await api.sendRichMarkdown(route.binding, `## Notifications ${registration.muted ? "muted" : "enabled"}`); }
          else await api.sendRichMarkdown(route.binding, renderStatus(route.binding));
        }
      }, (error) => console.error("pi-telegram hub error:", error instanceof Error ? error.message : String(error)));
      hub.start(); const existing = await store.get(instanceId); if (existing && "chatId" in existing && "threadId" in existing) hub.register(existing as import("./src/types.ts").TopicBinding);
    } catch (error) { console.error("pi-telegram disabled:", error instanceof Error ? error.message : String(error)); }
  });
  pi.on("agent_start", () => { generation++; gate.agentStart(); }); pi.on("message_end", (event) => { const text = assistantText(event.message); if (text) gate.assistantMessage(text); }); pi.on("agent_end", () => gate.agentEnd()); pi.on("agent_settled", (_event, ctx) => { gate.agentSettled(); scheduleDelivery(ctx); });
  pi.on("session_before_compact", () => { generation++; gate.compactionBegin(); });
  pi.on("session_compact", () => { generation++; gate.compactionEnd(); });
  pi.on("session_shutdown", async (event) => { generation++; gate.reset(); hub?.stop(); if (event.reason === "quit" && runtime) try { await runtime.service.markOffline(runtime.instanceId); } catch (error) { console.error("pi-telegram offline update failed:", error instanceof Error ? error.message : String(error)); } hub = undefined; runtime = undefined; });
  pi.events.on("subagent:async-started", (value: unknown) => { const id = (value as { id?: unknown })?.id; if (typeof id === "string") { generation++; gate.subagentStarted(id); } }); pi.events.on("subagent:async-complete", (value: unknown) => { const id = (value as { id?: unknown })?.id; if (typeof id === "string") gate.subagentComplete(id); });
}

export * from "./src/api.ts";
export * from "./src/background-work.ts";
export * from "./src/config.ts";
export * from "./src/file-lock.ts";
export * from "./src/herdr.ts";
export * from "./src/hub-client.ts";
export * from "./src/hub.ts";
export * from "./src/protocol.ts";
export * from "./src/routing.ts";
export * from "./src/quiescence.ts";
export * from "./src/rich.ts";
export * from "./src/runtime-state.ts";
export * from "./src/service.ts";
export * from "./src/store.ts";
export * from "./src/topic-name.ts";
export * from "./src/types.ts";
