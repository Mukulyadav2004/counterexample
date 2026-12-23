import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { TargetConfig } from "./config.ts";
import { executable } from "./executable.ts";

function git(dir: string, ...args: string[]): string | undefined {
  const result = spawnSync(executable("git"), ["-C", dir, ...args], { encoding: "utf8", timeout: 60_000, env: {
    ...process.env, GIT_TERMINAL_PROMPT: "0",
  } });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

const fullHash = /^[0-9a-f]{40}$/;

async function resolveCommit(project: string, pin: string): Promise<string> {
  if (fullHash.test(pin)) return pin;
  // Git fetch wants an advertised ref or a full object ID, not an abbreviated SHA.
  const response = await fetch(`https://api.github.com/repos/${project}/commits/${pin}`, {
    headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("cannot resolve the pinned commit; set BASE_REPO to a local checkout");
  const { sha } = await response.json();
  if (typeof sha !== "string" || !fullHash.test(sha) || !sha.startsWith(pin)) throw new Error("invalid pinned commit response");
  return sha;
}

export async function pinnedRepo(cache: string, { upstream, commit }: Pick<TargetConfig, "upstream" | "commit">): Promise<string> {
  if (!commit || !/^[0-9a-f]{7,40}$/.test(commit) || !upstream || !/^[\w.-]+\/[\w.-]+$/.test(upstream)) {
    throw new Error("invalid repository pin");
  }
  if (existsSync(join(cache, ".git"))) {
    if (git(cache, "rev-parse", "--verify", "HEAD")?.startsWith(commit)) return cache;
  } else {
    mkdirSync(cache, { recursive: true });
    if (git(cache, "init", "--quiet") === undefined) throw new Error("could not initialize the checkout cache");
  }
  let sha = git(cache, "rev-parse", "--verify", `${commit}^{commit}`);
  if (!sha) {
    try { sha = await resolveCommit(upstream, commit); }
    catch { throw new Error("cannot resolve the pinned commit; set BASE_REPO to a local checkout"); }
    if (git(cache, "fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules",
      `https://github.com/${upstream}.git`, sha) === undefined) {
      throw new Error("cannot fetch the pinned commit; set BASE_REPO to a local checkout");
    }
  }
  if (git(cache, "checkout", "--quiet", "--detach", sha) === undefined) throw new Error("could not check out the pinned commit");
  return cache;
}
