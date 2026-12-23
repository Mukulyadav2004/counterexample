import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { TargetConfig } from "./config.ts";
import { hasCode, publishFile } from "./durable-file.ts";
import { executable } from "./executable.ts";
import { askLocal, type ModelOptions } from "./local-model.ts";
import { readLog, type LogEvent } from "./log.ts";
import { listTargets, type Target } from "./manifest.ts";
import { indexCallers, isPrivate } from "./verify-source.ts";

const RECENT_MS = 14 * 24 * 60 * 60 * 1000;
export type Tried = { target: string; codeHash: string };
export type RankedTarget = Target & Tried & { score: number; callers: number; recent: boolean };
type ScoutConfig = Pick<TargetConfig, "sources">;
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const triedKey = ({ target, codeHash }: Tried) => `${target}:${codeHash}`;

function history(dir: string): Tried[] {
  let text: string;
  try { text = readFileSync(join(dir, "tried.jsonl"), "utf8"); }
  catch (error) { if (hasCode(error, "ENOENT")) return []; throw error; }
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

// The caller holds the run lock; publish the whole journal atomically to avoid torn records.
export function recordTried(dir: string, { target, codeHash }: Tried) {
  const rows = history(dir);
  if (rows.some((row) => row.target === target && row.codeHash === codeHash)) return;
  rows.push({ target, codeHash });
  publishFile(dir, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    (temp) => renameSync(temp, join(dir, "tried.jsonl")));
}

function filesSince(repo: string, cutoff: number) {
  const localChange = (file: string) => statSync(file).mtimeMs >= cutoff;
  if (!existsSync(join(repo, ".git"))) return localChange;
  const gitNames = (...args: string[]) => new Set(execFileSync(executable("git"), ["-C", repo, ...args], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  }).split("\0").filter(Boolean));
  const tracked = gitNames("ls-files", "-z");
  const head = spawnSync(executable("git"), ["-C", repo, "rev-parse", "--verify", "--quiet", "HEAD"], { stdio: "ignore" });
  if (head.status === 1) return localChange;
  if (head.status !== 0) throw new Error("Could not read repository HEAD", { cause: head.error });
  const recent = gitNames("log", `--since-as-filter=${new Date(cutoff).toISOString()}`, "--format=", "--name-only", "--no-renames", "-z", "HEAD", "--");
  const dirty = gitNames("diff", "--name-only", "--no-renames", "-z", "HEAD", "--");
  return (file: string) => {
    const path = relative(repo, file);
    return recent.has(path) || ((!tracked.has(path) || dirty.has(path)) && localChange(file));
  };
}

export function rankTargets(dir: string, repo: string, config: ScoutConfig, now = Date.now()): RankedTarget[] {
  const tried = new Set(history(dir).map(triedKey));
  const changed = filesSince(repo, now - RECENT_MS);
  const count = indexCallers(repo, config);
  const files = new Map<string, { recent: boolean; codeHash: string }>();
  return listTargets(repo, config).map((entry) => {
    let metadata = files.get(entry.file);
    if (!metadata) {
      metadata = { recent: changed(entry.file), codeHash: hash(readFileSync(entry.file)) };
      files.set(entry.file, metadata);
    }
    const callers = count(entry.file, entry.fn);
    const target = hash(JSON.stringify([relative(repo, entry.file), entry.fn]));
    const score = (metadata.recent ? 3 : 0) + (entry.limits.length ? 2 : 0) + Math.min(callers, 5) -
      (tried.has(triedKey({ target, codeHash: metadata.codeHash })) ? 5 : 0);
    return { ...entry, ...metadata, callers, target, score };
  }).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file, "en") || a.fn.localeCompare(b.fn, "en"));
}

function pastFailures(dir: string) {
  let failures = 0;
  for (const { role, type } of readLog(dir)) {
    if (role !== "scout") continue;
    if (type === "model-pick") failures = 0;
    if (type === "model-fallback") failures++;
    if (failures >= 3) break;
  }
  return failures;
}

export function createScout(dir: string, repo: string, config: ScoutConfig,
  log: { append: (event: LogEvent) => unknown }, options: ModelOptions = {}) {
  let failures = pastFailures(dir);
  return { async pick(deadline = Infinity) {
    const top = rankTargets(dir, repo, config).slice(0, 10);
    if (!top.length || Date.now() >= deadline) return;
    if (failures >= 3) {
      log.append({ role: "scout", type: "model-skipped", text: "Picked top score; model disabled for this run" });
      return top[0];
    }
    const candidates = top.map(({ file, fn, score, callers, recent, limits }, index) => ({ index, score, callers, recent,
      numericLimit: limits.length > 0, ...(!isPrivate(file, fn) && { file: relative(repo, file), fn }) }));
    const prompt = `Pick one candidate for deeper functional testing. Reply with ONE zero-based integer index and nothing else.\n${JSON.stringify(candidates)}`;
    const answer = (await askLocal(prompt, 16, { ...options, timeoutMs:
      Math.min(options.timeoutMs ?? 60_000, deadline - Date.now()) }))?.trim();
    const index = answer && /^[0-9]$/.test(answer) ? Number(answer) : -1;
    if (top[index]) {
      log.append({ role: "scout", type: "model-pick", text: "Picked model index", data: { index } });
      failures = 0;
      return top[index];
    }
    log.append({ role: "scout", type: "model-fallback", text: "Picked top score after model failure",
      data: { reason: answer ? "invalid-index" : "no-answer", failures: ++failures } });
    return top[0];
  } };
}
