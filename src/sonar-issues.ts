import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { targetRepoDir, type TargetConfig } from "./config.ts";
import { readJson, saveJson } from "./crew-queue.ts";
import type { CrewStep, StepResult } from "./crew-workflow.ts";
import { fixRepo, resetCheckout } from "./fix-checkout.ts";
import { functionSpan } from "./function-span.ts";
import { GateError } from "./gate-pr.ts";
import { analysisOf, get, api, pollMs, scan, sonar, type Sonar } from "./gate-sonar.ts";
import { listTargets } from "./manifest.ts";
import { createTestTexts } from "./test-texts.ts";
import { isPrivate } from "./verify-source.ts";

export const scopeFile = "sonar-scope.json";
export const minTexts = 3;
const scanBudgetMs = 20 * 60_000;
const pageSize = 500;
const maxOpen = 10_000; // SonarQube Cloud does not list more
export type SonarIssue = { key: string; rule: string; line: number; message: string; minutes: number };
export type Candidate = { file: string; fn: string; issues: SonarIssue[] };
type Raw = { key?: unknown; rule?: unknown; line?: unknown; message?: unknown; effort?: unknown; component?: unknown };
type Place = { file: string; fn: string };

/** Functions that the crew can compare: exported, one text goes in, and the project's tests have texts for them. */
export function provable(repo: string, config: TargetConfig): Place[] {
  const textsFor = createTestTexts(repo, 1);
  const sources = new Map<string, string>();
  return listTargets(repo, config).flatMap(({ file, fn }) => {
    if (!sources.has(file)) sources.set(file, readFileSync(file, "utf8"));
    const place = { file: relative(repo, file), fn };
    if (isPrivate(place.file, fn) || /[,*?]/.test(place.file)) return [];
    if (functionSpan(sources.get(file)!, fn)?.params !== 1 || textsFor(file, fn).length < minTexts) return [];
    return [place];
  });
}

// One run asks SonarQube about the same files every time, so that a missing issue means a fixed issue.
function scopeOf(dir: string, base: string, config: TargetConfig): Place[] {
  const saved = readJson<Place[]>(join(dir, scopeFile));
  if (saved) return saved;
  const scope = provable(base, config);
  saveJson(dir, scopeFile, scope);
  return scope;
}

export function inScope(dir: string, file: string) {
  return readJson<Place[]>(join(dir, scopeFile))?.some((place) => place.file === file) ?? false;
}

const minutes = (effort: unknown) => {
  const match = /^(?:(\d+)h)?(?:(\d+)min)?$/.exec(typeof effort === "string" ? effort : "");
  return match ? Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0) : 0;
};

async function openIssues(settings: Sonar, deadline: number) {
  const found: (SonarIssue & { file: string })[] = [];
  const prefix = `${settings.project}:`;
  for (let page = 1, seen = 0; ; page++) {
    const url = api(settings, "api/issues/search", { componentKeys: settings.project, branch: "main", issueStatuses: "OPEN,CONFIRMED",
      p: String(page), ps: String(pageSize) });
    const reply = await get<{ issues: Raw[]; paging?: { total?: number } }>(url, settings, deadline);
    if (!Array.isArray(reply?.issues)) throw new GateError("SonarQube issues could not be read");
    for (const { key, rule, line, message, effort, component } of reply.issues) {
      if (typeof key !== "string" || typeof rule !== "string" || typeof message !== "string" || typeof component !== "string") {
        throw new GateError("Invalid SonarQube issue");
      }
      if (!Number.isSafeInteger(line) || !component.startsWith(prefix)) continue;
      found.push({ key, rule, line: Number(line), message: message.replaceAll(settings.token, "[redacted]"), minutes: minutes(effort), file: component.slice(prefix.length) });
    }
    seen += reply.issues.length;
    const total = reply.paging?.total ?? seen;
    if (seen >= Math.min(total, maxOpen) || !reply.issues.length) return { total, found };
  }
}

/** Which open issues are inside a function that the crew can compare, and that nobody changed since the base. */
export function candidatesIn(scope: Place[], issues: (SonarIssue & { file: string })[], base: string, fork: string): Candidate[] {
  const byFile = new Map<string, (SonarIssue & { file: string })[]>();
  for (const issue of issues) byFile.set(issue.file, [...byFile.get(issue.file) ?? [], issue]);
  return scope.flatMap(({ file, fn }) => {
    const here = byFile.get(file);
    if (!here || ![base, fork].every((root) => existsSync(join(root, file)))) return [];
    const now = functionSpan(readFileSync(join(fork, file), "utf8"), fn);
    if (!now || now.text !== functionSpan(readFileSync(join(base, file), "utf8"), fn)?.text) return [];
    const inside = here.filter(({ line }) => line >= now.first && line <= now.last).map(({ file: _file, ...issue }) => issue);
    return inside.length ? [{ file, fn, issues: inside }] : [];
  });
}

/** What became of the issues that were picked in earlier rounds. */
function progress(dir: string, issues: SonarIssue[]) {
  const open = new Set(issues.map(({ key }) => key));
  const folder = join(dir, "findings");
  const gone: string[] = [], left: string[] = [];
  for (const name of existsSync(folder) ? readdirSync(folder).sort((a, b) => a.localeCompare(b, "en")) : []) {
    if (!/^C-\d{3,}\.json$/.test(name)) continue;
    const { id, issues: picked } = readJson<{ id: string; issues: SonarIssue[] }>(join(folder, name))!;
    (picked.some(({ key }) => open.has(key)) ? left : gone).push(id);
  }
  return { gone, left };
}

async function analyse(repo: string, files: string[], config: TargetConfig, settings: Sonar, deadline: number, interval: number) {
  let task: URL | undefined;
  await scan({ repo, source: files[0], test: files[0], config, deadline, files }, settings, undefined, (url) => { task = url; });
  if (!task) throw new GateError("Missing Sonar analysis task");
  while (Date.now() < deadline) {
    if (await analysisOf(settings, task, deadline)) return;
    await sleep(Math.max(0, Math.min(interval, deadline - Date.now())));
  }
  throw new GateError("SonarQube did not finish the analysis before the deadline");
}

export function createReadSonarStep(config: TargetConfig, options: { pollMs?: number } = {}): CrewStep {
  return async (input, { dir, deadline }): Promise<StepResult> => {
    if (input.verdict !== "PROCEED") return input;
    const until = Math.min(deadline, Date.now() + scanBudgetMs);
    try {
      const settings = sonar(config);
      const base = targetRepoDir(config.name), repo = fixRepo();
      if (!repo) throw new GateError("FIX_REPO must be separate from BASE_REPO");
      resetCheckout(repo, config.resetPaths);
      const scope = scopeOf(dir, base, config);
      const files = [...new Set(scope.map(({ file }) => file))].filter((file) => existsSync(join(repo, file)));
      if (!files.length) throw new GateError("No function here can be compared");
      await analyse(repo, files, config, settings, until, options.pollMs ?? pollMs);
      const { total, found } = await openIssues(settings, until);
      const candidates = candidatesIn(scope, found, base, repo);
      return { verdict: "PROCEED", files: files.length, open: total, candidates, ...progress(dir, found),
        inReach: candidates.reduce((sum, { issues }) => sum + issues.length, 0), functions: candidates.length };
    } catch (error) {
      return { verdict: "UNKNOWN", reason: error instanceof GateError ? error.message : "SonarQube issues could not be read" };
    }
  };
}
