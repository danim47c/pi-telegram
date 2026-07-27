import { execFileSync } from "node:child_process";
import { basename, dirname, isAbsolute, resolve } from "node:path";

function git(cwd: string, ...args: string[]): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).trim() || undefined;
  } catch { return undefined; }
}

function repositoryName(cwd: string): string | undefined {
  const common = git(cwd, "rev-parse", "--git-common-dir");
  if (!common) return undefined;
  const absolute = isAbsolute(common) ? common : resolve(cwd, common);
  return basename(dirname(absolute));
}

function stripRemote(branch: string | undefined, remote: string): string | undefined {
  return branch?.startsWith(`${remote}/`) ? branch.slice(remote.length + 1) : branch;
}

function defaultBranch(cwd: string, currentBranch: string): string | undefined {
  const configuredRemote = git(cwd, "config", `branch.${currentBranch}.remote`);
  const remotes = [...new Set([configuredRemote, "origin", ...(git(cwd, "remote")?.split("\n") ?? [])].filter((value): value is string => Boolean(value) && value !== "."))];

  for (const remote of remotes) {
    const localHead = git(cwd, "symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`);
    const branch = stripRemote(localHead, remote);
    if (branch) return branch;
  }

  for (const remote of remotes) {
    const result = git(cwd, "ls-remote", "--symref", remote, "HEAD");
    const match = result?.match(/^ref:\s+refs\/heads\/(.+)\s+HEAD$/m);
    if (match?.[1]) return match[1];
  }
  const localBranches = git(cwd, "for-each-ref", "--format=%(refname:short)", "refs/heads")?.split("\n").filter(Boolean) ?? [];
  if (localBranches.length === 1) return localBranches[0];
  return undefined;
}

export function topicNameForCwd(cwd: string): string {
  const repo = repositoryName(cwd);
  if (!repo) return basename(resolve(cwd)) || "Pi";
  const branch = git(cwd, "symbolic-ref", "--quiet", "--short", "HEAD");
  if (!branch) return repo;
  const primary = defaultBranch(cwd, branch);
  return (primary === branch ? repo : `${branch} · ${repo}`).slice(0, 128);
}
