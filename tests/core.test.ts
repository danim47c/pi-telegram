import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelegramApi } from "../src/api.ts";
import { loadConfig } from "../src/config.ts";
import { renderStatus, routeMessage } from "../src/routing.ts";
import { PiTelegramService } from "../src/service.ts";
import { BindingStore } from "../src/store.ts";
import { QuiescenceGate } from "../src/quiescence.ts";
import { splitRichMarkdown } from "../src/rich.ts";
import { hasActiveBackgroundWork } from "../src/background-work.ts";
import { RuntimeStateStore } from "../src/runtime-state.ts";
import { topicNameForCwd } from "../src/topic-name.ts";
import { herdrPanelName } from "../src/herdr.ts";
import { HUB_PROTOCOL_VERSION, parseClientFrame } from "../src/protocol.ts";
import { TelegramHub } from "../src/hub.ts";
import type { TelegramMessage, TopicBinding } from "../src/types.ts";

const temporary: string[] = [];
afterEach(async () => Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true }))));
async function temp(): Promise<string> { const path = await mkdtemp(join(tmpdir(), "pi-telegram-")); temporary.push(path); return path; }

function fakeFetch(handler: (method: string, body: Record<string, unknown>) => unknown | Promise<unknown>): typeof fetch {
  return (async (input, init) => {
    const method = String(input).split("/").at(-1)!;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return Response.json({ ok: true, result: await handler(method, body) });
  }) as typeof fetch;
}

const binding: TopicBinding = {
  instanceId: "pane:test", baseName: "Test", slot: 1, name: "Test", chatId: 10, threadId: 20,
  muted: false, online: true, updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("Telegram API", () => {
  test("requires private topics", async () => {
    const api = new TelegramApi("not-a-secret", fakeFetch(() => ({ id: 1, has_topics_enabled: false })));
    expect(api.requirePrivateTopics()).rejects.toThrow("enable Topics");
  });

  test("creates private topic and sends native rich markdown to it", async () => {
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const api = new TelegramApi("not-a-secret", fakeFetch((method, body) => {
      calls.push({ method, body });
      if (method === "getMe") return { id: 1, has_topics_enabled: true };
      if (method === "createForumTopic") return { message_thread_id: 20, name: "Test" };
      return { message_id: 99 };
    }));
    await api.requirePrivateTopics();
    await api.createTopic(10, "Test");
    await api.sendRichMarkdown({ chatId: 10, threadId: 20 }, "# Done");
    expect(calls).toEqual([
      { method: "getMe", body: {} },
      { method: "createForumTopic", body: { chat_id: 10, name: "Test" } },
      { method: "sendRichMessage", body: {
        chat_id: 10, message_thread_id: 20,
        rich_message: { markdown: "# Done", skip_entity_detection: true },
      } },
    ]);
  });
});

describe("configuration and persistence", () => {
  test("loads one source without duplicating the token", async () => {
    const dir = await temp(); const source = join(dir, "telegram.json");
    await writeFile(source, JSON.stringify({ botToken: "secret-value", allowedUserId: 10 }));
    const config = await loadConfig({ PI_TELEGRAM_CONFIG_SOURCE: source, PI_TELEGRAM_DATA_DIR: join(dir, "data") });
    expect(config).toEqual({ botToken: "secret-value", ownerUserId: 10, privateChatId: 10, dataDir: join(dir, "data") });
  });

  test("registers locally without calling Telegram or creating a topic", async () => {
    const dir = await temp(); let calls = 0; const store = new BindingStore(dir);
    const api = new TelegramApi("x", fakeFetch(() => { calls++; return {}; }));
    const service = new PiTelegramService({ botToken: "x", ownerUserId: 10, privateChatId: 10, dataDir: dir }, api, store);
    const registration = await service.register("instance-a", "repo");
    expect(registration).toMatchObject({ instanceId: "instance-a", name: "repo", slot: 1, online: true });
    expect(calls).toBe(0); expect(await store.list()).toEqual([]);
    expect((await stat(dir)).mode & 0o777).toBe(0o700); expect((await stat(store.path)).mode & 0o777).toBe(0o600);
  });

  test("allocates stable names for concurrent instances in the same context", async () => {
    const dir = await temp(); const stores = [new BindingStore(dir), new BindingStore(dir), new BindingStore(dir)];
    const registrations = await Promise.all(stores.map((store, index) => store.register(`instance-${index}`, "branch · repo")));
    expect(registrations.map((item) => item.registration.name).sort()).toEqual(["branch · repo", "branch · repo · 2", "branch · repo · 3"]);
    expect((await stores[0]!.register("instance-1", "branch · repo")).registration.name).toBe(registrations[1]!.registration.name);
  });
  test("uses distinct Herdr pane names before falling back to counters", async () => {
    const dir = await temp(); const store = new BindingStore(dir);
    expect((await store.register("a", "repo", "alpha")).registration.name).toBe("repo · alpha");
    expect((await store.register("b", "repo", "beta")).registration.name).toBe("repo · beta");
    expect((await store.register("c", "repo", "alpha")).registration.name).toBe("repo · alpha · 2");
  });
  test("migrates duplicate legacy names to deterministic unique slots", async () => {
    const dir = await temp(); await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "bindings.json"), JSON.stringify({ version: 1, bindings: {
      first: { ...binding, instanceId: "first" }, second: { ...binding, instanceId: "second", threadId: 21 },
    } }));
    const registrations = await new BindingStore(dir).listRegistrations();
    expect(registrations.map((item) => [item.instanceId, item.name, item.slot])).toEqual([
      ["first", "Test", 1], ["second", "Test · 2", 2],
    ]);
  });

  test("creates the topic only on first delivery and reuses it concurrently", async () => {
    const dir = await temp(); let creates = 0;
    const api = new TelegramApi("x", fakeFetch(async (method) => {
      if (method === "getMe") return { id: 1, has_topics_enabled: true };
      if (method === "createForumTopic") { creates++; await Bun.sleep(20); return { message_thread_id: 77, name: "repo" }; }
      return true;
    }) as typeof fetch);
    const config = { botToken: "x", ownerUserId: 10, privateChatId: 10, dataDir: dir };
    const services = [new PiTelegramService(config, api, new BindingStore(dir)), new PiTelegramService(config, api, new BindingStore(dir))];
    await services[0]!.register("same", "repo");
    const results = await Promise.all(services.map((service) => service.ensureTopic("same")));
    expect(creates).toBe(1); expect(results[0]?.threadId).toBe(77); expect(results[1]?.threadId).toBe(77);
  });

  test("keeps an existing topic name fixed when repository context changes", async () => {
    const dir = await temp(); const store = new BindingStore(dir); let created = 0;
    const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const api = new TelegramApi("x", fakeFetch((method, body) => {
      calls.push({ method, body }); if (method === "getMe") return { id: 1, has_topics_enabled: true };
      if (method === "createForumTopic") { created++; return { message_thread_id: 20, name: "repo" }; } return true;
    }));
    const service = new PiTelegramService({ botToken: "x", ownerUserId: 10, privateChatId: 10, dataDir: dir }, api, store);
    await service.register("same", "repo"); await service.ensureTopic("same"); calls.length = 0;
    const renamed = await service.register("same", "feature/test · repo");
    expect(renamed.name).toBe("repo");
    expect(calls).toEqual([]);
  });

  test("marks a provisioned topic offline but a registration without messages stays silent", async () => {
    const dir = await temp(); const store = new BindingStore(dir); const calls: string[] = [];
    const api = new TelegramApi("x", fakeFetch((method) => { calls.push(method); if (method === "getMe") return { id: 1, has_topics_enabled: true }; if (method === "createForumTopic") return { message_thread_id: 20, name: "repo" }; return true; }));
    const service = new PiTelegramService({ botToken: "x", ownerUserId: 10, privateChatId: 10, dataDir: dir }, api, store);
    await service.register("silent", "repo"); await service.markOffline("silent"); expect(calls).toEqual([]);
    await service.register("visible", "repo"); await service.ensureTopic("visible"); calls.length = 0; await service.markOffline("visible");
    expect(calls).toEqual([]);
  });
});

describe("inbound routing", () => {
  const config = { botToken: "x", ownerUserId: 1, privateChatId: 10, dataDir: "/tmp/x" };
  function message(overrides: Partial<TelegramMessage> = {}): TelegramMessage {
    return { message_id: 1, message_thread_id: 20, is_topic_message: true,
      chat: { id: 10, type: "private" }, from: { id: 1 }, text: "hello", ...overrides };
  }

  test("routes only authorized bound topic messages", () => {
    expect(routeMessage(config, [binding], message())).toMatchObject({ kind: "prompt", text: "hello" });
    expect(routeMessage(config, [binding], message({ from: { id: 2 } }))).toEqual({ kind: "ignore", reason: "sender is not authorized" });
    expect(routeMessage(config, [binding], message({ message_thread_id: 21 }))).toEqual({ kind: "ignore", reason: "topic is not bound" });
    expect(routeMessage(config, [binding], message({ is_topic_message: false }))).toEqual({ kind: "ignore", reason: "message is not in a topic" });
  });

  test("recognizes exactly status and mute via bot_command entities", () => {
    const status = message({ text: "/status@my_bot", entities: [{ type: "bot_command", offset: 0, length: 14 }] });
    const mute = message({ text: "/mute", entities: [{ type: "bot_command", offset: 0, length: 5 }] });
    const help = message({ text: "/help", entities: [{ type: "bot_command", offset: 0, length: 5 }] });
    expect(routeMessage(config, [binding], status)).toMatchObject({ kind: "command", command: "status" });
    expect(routeMessage(config, [binding], mute)).toMatchObject({ kind: "command", command: "mute" });
    expect(routeMessage(config, [binding], help)).toMatchObject({ kind: "ignore", reason: "unsupported command" });
  });

  test("renders a rich status without secrets", () => {
    const output = renderStatus(binding);
    expect(output).toContain("## Pi status");
    expect(output).toContain("Notifications | Enabled");
    expect(output).not.toContain("botToken");
  });
});

describe("stable waiting delivery", () => {
  test("waits for agent_settled, idle state, no pending input and no subagents", () => {
    const gate = new QuiescenceGate();
    gate.agentStart(); gate.assistantMessage("Final answer"); gate.agentEnd();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
    gate.subagentStarted("child"); gate.agentSettled();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
    gate.subagentComplete("child");
    expect(gate.evaluate({ idle: false, pendingMessages: false })).toBeUndefined();
    expect(gate.evaluate({ idle: true, pendingMessages: true })).toBeUndefined();
    expect(gate.evaluate({ idle: true, pendingMessages: false, externalWork: true })).toBeUndefined();
    const delivery = gate.evaluate({ idle: true, pendingMessages: false });
    expect(delivery?.text).toBe("Final answer");
    expect(gate.evaluate({ idle: true, pendingMessages: false }, delivery?.fingerprint)).toBeUndefined();
  });

  test("new agent activity invalidates a pending candidate", () => {
    const gate = new QuiescenceGate();
    gate.assistantMessage("stale"); gate.agentSettled(); gate.agentStart(); gate.agentSettled();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
  });
  test("becomes deliverable after the last subagent completes", () => {
    const gate = new QuiescenceGate(); gate.assistantMessage("waiting"); gate.subagentStarted("child"); gate.agentSettled();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined(); gate.subagentComplete("child");
    expect(gate.evaluate({ idle: true, pendingMessages: false })?.text).toBe("waiting");
  });
  test("delivers identical text again in a later root turn", () => {
    const gate = new QuiescenceGate(); gate.agentStart(); gate.assistantMessage("same"); gate.agentSettled();
    const first = gate.evaluate({ idle: true, pendingMessages: false }); expect(first).toBeDefined();
    gate.agentStart(); gate.assistantMessage("same"); gate.agentSettled();
    const second = gate.evaluate({ idle: true, pendingMessages: false }, first?.fingerprint);
    expect(second).toBeDefined(); expect(second?.fingerprint).not.toBe(first?.fingerprint);
  });
  test("suppresses stale delivery during compaction and waits for post-compaction output", () => {
    const gate = new QuiescenceGate(); gate.agentStart(); gate.assistantMessage("before"); gate.agentSettled();
    expect(gate.evaluate({ idle: true, pendingMessages: false })?.text).toBe("before");

    gate.compactionBegin();
    expect(gate.isCompacting).toBe(true);
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
    gate.assistantMessage("compaction summary");
    gate.agentSettled();
    gate.compactionEnd();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();

    gate.assistantMessage("after"); gate.agentSettled();
    expect(gate.evaluate({ idle: true, pendingMessages: false })?.text).toBe("after");
  });
  test("keeps the compaction lock until nested windows finish", () => {
    const gate = new QuiescenceGate(); gate.agentStart(); gate.assistantMessage("answer"); gate.agentSettled();
    gate.compactionBegin(); gate.compactionBegin();
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
    expect(gate.compactionEnd()).toBe(1);
    expect(gate.evaluate({ idle: true, pendingMessages: false })).toBeUndefined();
    expect(gate.compactionEnd()).toBe(0);
    expect(gate.isCompacting).toBe(false);
  });
});

describe("background work reconciliation", () => {
  test("detects active work that predates extension event listeners", () => {
    const symbol = Symbol.for("pi-subagents.background-work.v1");
    const globalObject = globalThis as Record<PropertyKey, unknown>; const previous = globalObject[symbol];
    globalObject[symbol] = { version: 1, providers: new Map([["test", { listActiveWork: () => [{ id: "child", sessionId: "session" }] }]]) };
    try { expect(hasActiveBackgroundWork("session")).toBe(true); expect(hasActiveBackgroundWork("other")).toBe(false); }
    finally { if (previous === undefined) delete globalObject[symbol]; else globalObject[symbol] = previous; }
  });
});

describe("hub protocol", () => {
  test("accepts only versioned authenticated registration frames", () => {
    expect(parseClientFrame(JSON.stringify({ version: HUB_PROTOCOL_VERSION, type: "register", secret: "shared", instanceId: "machine:pi", chatId: 10, threadId: 20 }))).toMatchObject({ type: "register", instanceId: "machine:pi" });
    expect(parseClientFrame(JSON.stringify({ version: 2, type: "register", secret: "shared", instanceId: "x", chatId: 10, threadId: 20 }))).toBeUndefined();
    expect(parseClientFrame(JSON.stringify({ version: 1, type: "register", secret: "", instanceId: "x", chatId: 10, threadId: 20 }))).toBeUndefined();
    expect(parseClientFrame("not json")).toBeUndefined();
  });
});

describe("hub routing", () => {
  test("forwards a topic update only to its registered WebSocket client", async () => {
    const dir = await temp(); let calls = 0;
    const api = { getUpdates: async () => {
      calls++;
      if (calls === 1) return [];
      if (calls === 2) { await Bun.sleep(100); return [{ update_id: 1, message: { message_id: 1, message_thread_id: 20, is_topic_message: true, chat: { id: 10, type: "private" }, text: "hello" } }]; }
      await Bun.sleep(20); return [];
    } } as unknown as TelegramApi;
    const hub = new TelegramHub({ botToken: "x", ownerUserId: 1, privateChatId: 10, dataDir: dir, hubHost: "127.0.0.1", hubPort: 0, hubSecret: "shared" }, api);
    const running = await hub.start(); const socket = new WebSocket(`ws://127.0.0.1:${running.port}`);
    const received = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("hub message timeout")), 1_000);
      socket.onopen = () => socket.send(JSON.stringify({ version: 1, type: "register", secret: "shared", instanceId: "pi-a", chatId: 10, threadId: 20 }));
      socket.onmessage = (event) => { const frame = JSON.parse(String(event.data)); if (frame.type === "message") { clearTimeout(timeout); resolve(frame.message.text); } };
      socket.onerror = () => reject(new Error("websocket error"));
    });
    expect(received).toBe("hello"); socket.close(); await running.stop();
  });
});

describe("polling state", () => {
  test("starts uninitialized so runtime can discard historical updates once", async () => {
    const dir = await temp(); const state = new RuntimeStateStore(dir);
    expect(await state.initialized()).toBe(false); await state.initialize(42);
    expect(await state.initialized()).toBe(true); expect(await state.nextUpdateId()).toBe(42);
  });
});

describe("Rich Markdown chunking", () => {
  test("splits on semantic block boundaries and respects limits", () => {
    const chunks = splitRichMarkdown(["# Heading", "paragraph one", "paragraph two", "paragraph three"].join("\n\n"), 28, 2);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 28)).toBe(true);
    expect(chunks.join("\n\n")).toContain("paragraph three");
  });
  test("closes and reopens oversized fenced code", () => {
    const chunks = splitRichMarkdown(`\`\`\`ts\n${"const x = 1;\n".repeat(20)}\`\`\``, 70, 500);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.startsWith("```ts\n") && chunk.endsWith("\n```") && chunk.length <= 70)).toBe(true);
  });
});

describe("topic naming", () => {
  async function repositoryWithDefaultBranch(defaultBranch: string): Promise<string> {
    const parent = await temp(); const bare = join(parent, "remote.git"); const seed = join(parent, "seed"); const repo = join(parent, "my-repo");
    await Bun.$`git init -q --bare ${bare}`;
    await Bun.$`git init -q -b ${defaultBranch} ${seed}`;
    await Bun.$`git -C ${seed} config user.email test@example.com`;
    await Bun.$`git -C ${seed} config user.name Test`;
    await writeFile(join(seed, "README.md"), "test\n");
    await Bun.$`git -C ${seed} add README.md`;
    await Bun.$`git -C ${seed} commit -qm init`;
    await Bun.$`git -C ${seed} remote add origin ${bare}`;
    await Bun.$`git -C ${seed} push -q -u origin ${defaultBranch}`;
    await Bun.$`git -C ${bare} symbolic-ref HEAD refs/heads/${defaultBranch}`;
    await Bun.$`git clone -q ${bare} ${repo}`;
    return repo;
  }
  test("uses only the repository name on its arbitrary default branch", async () => {
    const repo = await repositoryWithDefaultBranch("trunk");
    expect(topicNameForCwd(repo)).toBe("my-repo");
  });
  test("prefixes non-primary branches", async () => {
    const repo = await repositoryWithDefaultBranch("stable");
    await Bun.$`git -C ${repo} switch -qc feature/cool`;
    expect(topicNameForCwd(repo)).toBe("feature/cool · my-repo");
  });
  test("treats the only local branch as primary when no remote exists", async () => {
    const parent = await temp(); const repo = join(parent, "my-repo");
    await Bun.$`git init -q -b release ${repo}`;
    await Bun.$`git -C ${repo} config user.email test@example.com`;
    await Bun.$`git -C ${repo} config user.name Test`;
    await writeFile(join(repo, "README.md"), "test\n"); await Bun.$`git -C ${repo} add README.md`; await Bun.$`git -C ${repo} commit -qm init`;
    expect(topicNameForCwd(repo)).toBe("my-repo");
  });
  test("does not guess when multiple local branches have no default metadata", async () => {
    const parent = await temp(); const repo = join(parent, "my-repo");
    await Bun.$`git init -q -b release ${repo}`;
    await Bun.$`git -C ${repo} config user.email test@example.com`; await Bun.$`git -C ${repo} config user.name Test`;
    await writeFile(join(repo, "README.md"), "test\n"); await Bun.$`git -C ${repo} add README.md`; await Bun.$`git -C ${repo} commit -qm init`;
    await Bun.$`git -C ${repo} branch legacy`;
    expect(topicNameForCwd(repo)).toBe("release · my-repo");
  });
  test("uses the folder outside a repository", async () => {
    const dir = await temp(); expect(topicNameForCwd(dir)).toBe(dir.split("/").at(-1)!);
  });
});

describe("Herdr panel naming", () => {
  const env = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_TAB_ID: "w1:t3" };
  test("prefers an explicit pane label", () => {
    const runner = (args: string[]) => args[0] === "pane" ? JSON.stringify({ result: { pane: { label: "review", tab_id: "w1:t3" } } }) : undefined;
    expect(herdrPanelName(env, runner)).toBe("review");
  });
  test("falls back to a named containing tab", () => {
    const runner = (args: string[]) => args[0] === "pane"
      ? JSON.stringify({ result: { pane: { label: null, title: null, tab_id: "w1:t3" } } })
      : JSON.stringify({ result: { tab: { label: "wip" } } });
    expect(herdrPanelName(env, runner)).toBe("wip");
  });
  test("ignores automatic numeric tab labels and malformed responses", () => {
    const numeric = (args: string[]) => args[0] === "pane"
      ? JSON.stringify({ result: { pane: { tab_id: "w1:t3" } } })
      : JSON.stringify({ result: { tab: { label: "3" } } });
    expect(herdrPanelName(env, numeric)).toBeUndefined();
    expect(herdrPanelName(env, () => "broken")).toBeUndefined();
    expect(herdrPanelName({}, numeric)).toBeUndefined();
  });
});
