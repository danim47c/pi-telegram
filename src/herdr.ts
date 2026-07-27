import { execFileSync } from "node:child_process";

interface PaneInfo { label?: string | null; title?: string | null; tab_id?: string }
interface TabInfo { label?: string | null }
type HerdrRunner = (args: string[]) => string | undefined;

function defaultRunner(args: string[]): string | undefined {
  try {
    return execFileSync("herdr", args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).trim() || undefined;
  } catch { return undefined; }
}

function parsed<T>(text: string | undefined, key: string): T | undefined {
  if (!text) return undefined;
  try { return (JSON.parse(text) as { result?: Record<string, unknown> }).result?.[key] as T | undefined; }
  catch { return undefined; }
}

function useful(value: string | null | undefined): string | undefined {
  const normalized = value?.trim();
  if (!normalized || /^\d+$/.test(normalized)) return undefined;
  return normalized.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").slice(0, 64);
}

export function herdrPanelName(env: NodeJS.ProcessEnv = process.env, runner: HerdrRunner = defaultRunner): string | undefined {
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID) return undefined;
  const pane = parsed<PaneInfo>(runner(["pane", "get", env.HERDR_PANE_ID]), "pane");
  if (!pane) return undefined;
  const paneName = useful(pane.label) ?? useful(pane.title);
  if (paneName) return paneName;
  const tabId = pane.tab_id ?? env.HERDR_TAB_ID;
  if (!tabId) return undefined;
  return useful(parsed<TabInfo>(runner(["tab", "get", tabId]), "tab")?.label);
}
