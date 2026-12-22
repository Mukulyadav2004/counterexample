import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { TargetConfig } from "./config.ts";
import { git } from "./fix-checkout.ts";

export type Report = (status: "OK" | "WARN" | "FIX", check: string, command?: string) => void;
type RepoVar = "BASE_REPO" | "FIX_REPO";
export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export function gitRead(repo: string, ...args: string[]) {
  try { return git(repo, ...args).trimEnd(); }
  catch { return undefined; }
}

function checkout(variable: RepoVar) {
  const path = process.env[variable];
  if (!path) return;
  try {
    const repo = realpathSync(path);
    const root = gitRead(repo, "rev-parse", "--show-toplevel");
    return root && realpathSync(root) === repo ? repo : undefined;
  } catch { return undefined; }
}

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function dependencies(repo: string) {
  if (existsSync(join(repo, "pnpm-lock.yaml"))) return "corepack pnpm install --frozen-lockfile";
  if (existsSync(join(repo, "yarn.lock"))) return "corepack yarn install";
  return existsSync(join(repo, "package-lock.json")) ? "npm ci" : "npm install";
}

function checkCheckout(report: Report, variable: RepoVar, paths: string[]) {
  const repo = checkout(variable);
  const git = `git -C "$${variable}"`;
  const configure = `read -r ${variable} && export ${variable}`;
  report(repo ? "OK" : "FIX", `${variable} is a checkout root${repo ? "" : " (enter an existing checkout path)"}`, configure);
  if (!repo) return;
  const status = paths.length ? gitRead(repo, "status", "--porcelain=v1", "--untracked-files=all",
    "--ignore-submodules=none", "--", ...paths) : "";
  const clean = status === "";
  const stash = `${git} stash push --include-untracked -- ${paths.map(quote).join(" ")}`;
  report(clean ? "OK" : "FIX", `${variable} resetPaths ${clean ? "are clean" : "are dirty or could not be checked"}`, stash);
  let installed = false;
  try { installed = statSync(join(repo, "node_modules"), { throwIfNoEntry: false })?.isDirectory() === true; }
  catch { /* Unreadable dependencies are not ready. */ }
  report(installed ? "OK" : "FIX", `${variable} node_modules ${installed ? "exists" : "is missing or unreadable"}`,
    `(cd -- "$${variable}" && ${dependencies(repo)})`);
  return repo;
}

export function checkCheckouts(config: TargetConfig, report: Report) {
  const base = checkCheckout(report, "BASE_REPO", config.resetPaths);
  const fix = checkCheckout(report, "FIX_REPO", config.resetPaths);
  if (base && fix) {
    const separate = !contains(base, fix) && !contains(fix, base);
    report(separate ? "OK" : "FIX", `BASE_REPO and FIX_REPO ${separate ? "are separate" : "overlap (enter a separate FIX_REPO path)"}`,
      "read -r FIX_REPO && export FIX_REPO");
  }
  if (base && config.commit) {
    const expected = gitRead(base, "rev-parse", "--verify", "--end-of-options", `${config.commit}^{commit}`);
    const correct = !!expected && expected === gitRead(base, "rev-parse", "HEAD");
    report(correct ? "OK" : "FIX", `BASE_REPO ${correct ? "is" : "is not"} at the configured commit`,
      `git -C "$BASE_REPO" switch --detach -- ${quote(config.commit)}`);
  }
  return fix;
}

export function checkUpstream(repo: string, report: Report) {
  const remotes = gitRead(repo, "remote");
  const absent = remotes !== undefined && !remotes.split("\n").includes("upstream");
  const urls = absent ? undefined : gitRead(repo, "remote", "get-url", "--push", "--all", "upstream");
  const safe = absent || !!urls && urls.split("\n").every((url) => url === "DISABLED");
  report(safe ? "OK" : "FIX", absent ? "FIX_REPO has no upstream remote" :
    `FIX_REPO upstream push ${safe ? "is DISABLED" : "is not confirmed DISABLED"}`,
    'git -C "$FIX_REPO" config --replace-all remote.upstream.pushurl DISABLED');
}
