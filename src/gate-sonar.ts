import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { TargetConfig } from "./config.ts";
import { readJson, saveJson } from "./crew-queue.ts";
import type { StepResult } from "./crew-workflow.ts";
import { executable } from "./executable.ts";
import { expandCommand, git, packageFolder } from "./fix-checkout.ts";
import { GateError, type Publication } from "./gate-pr.ts";
import { runCheck } from "./proof-checks.ts";

export type Sonar = { host: URL; organization: string; project: string; token: string };
// With files, SonarQube reads all of them. With strict, one new issue is enough to send a change back.
type Subject = { repo: string; source: string; test: string; config: TargetConfig; deadline: number; files?: string[]; strict?: boolean };
type Issue = { rule: string; line: number | null; message: string };
export const pollMs = 10_000;
const maxWaitMs = 600_000;
const wideScanMs = 900_000;
const lcov = "coverage/lcov.info";
const tsconfig = "tsconfig.counterexample.json";
// Without this the scanner loads every package of a large workspace and runs out of memory.
const compilerOptions = { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true,
  noResolve: true, skipLibCheck: true, types: [] };

export function sonar(config: TargetConfig): Sonar {
  const organization = process.env.SONAR_ORG, token = process.env.SONAR_TOKEN, project = config.sonarProjectKey;
  const host = new URL(process.env.SONAR_HOST_URL || "https://sonarcloud.io");
  const secureHost = host.protocol === "https:" || (host.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(host.hostname));
  if (!organization || !project || !token || !secureHost ||
      host.username || host.password || host.search || host.hash || [host.href, organization, project].some((value) => value.includes(token))) {
    throw new GateError("Sonar host, organization, project key or token is unavailable");
  }
  if (!host.pathname.endsWith("/")) host.pathname += "/";
  return { host, organization, project, token };
}

function coverageStamp(root: string) {
  const stat = statSync(join(root, lcov), { throwIfNoEntry: false, bigint: true });
  return stat?.isFile() ? `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}` : undefined;
}

async function coverage(subject: Subject, folder: string, temp: string) {
  const { repo, config, deadline, source, test } = subject;
  const command = config.commands.coverageCommand;
  if (!command) return "sonar.coverage.exclusions=**/*";
  const roots = [...new Set([repo, folder])];
  const previous = roots.map(coverageStamp);
  const result = await runCheck(repo, deadline, expandCommand(repo, config, { source, test }, command));
  if (result.code !== 0 || result.broken) throw new GateError("Coverage command failed");
  const root = roots.find((path, i) => {
    const stamp = coverageStamp(path);
    return stamp && stamp !== previous[i];
  });
  if (!root) throw new GateError("Coverage command did not write coverage/lcov.info");
  const report = readFileSync(join(root, lcov), "utf8").replace(/^SF:(.*)$/gm, (_, file: string) => {
    const path = relative(repo, resolve(root, file.trimEnd()));
    if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new GateError("Coverage source is outside FIX_REPO");
    return `SF:${path.split(sep).join("/")}`;
  });
  const path = join(temp, "lcov.info");
  writeFileSync(path, report, { mode: 0o600 });
  return `sonar.javascript.lcov.reportPaths=${relative(repo, path)}`;
}

function taskUrl(text: string, settings: Sonar) {
  const url = new URL(text);
  if (url.origin !== settings.host.origin || url.pathname !== new URL("api/ce/task", settings.host).pathname ||
      url.username || url.password || url.hash || !url.searchParams.get("id") || url.href.includes(settings.token)) {
    throw new GateError("Scanner did not report a trusted analysis task");
  }
  return url;
}

export function cleanScannerWork(repo: string) {
  if (git(repo, "ls-files", "--", ".scannerwork", tsconfig)) throw new GateError("Scanner work directory is tracked");
  for (const name of [".scannerwork", tsconfig]) rmSync(join(repo, name), { recursive: true, force: true });
}

export async function scan(subject: Subject, settings: Sonar, pr?: Publication, remember?: (url: URL) => void) {
  const { repo, config, source, deadline, files = [source] } = subject;
  const scannerWork = join(repo, ".scannerwork");
  const folder = packageFolder(repo, config, source);
  cleanScannerWork(repo);
  const temp = config.commands.coverageCommand ? mkdtempSync(join(repo, ".night-coverage-")) : repo;
  try {
    writeFileSync(join(repo, tsconfig), JSON.stringify({ compilerOptions, files }), { flag: "wx" });
    const properties = [`sonar.host.url=${settings.host.href.replace(/\/$/, "")}`, `sonar.organization=${settings.organization}`,
      `sonar.projectKey=${settings.project}`, `sonar.sources=${subject.files ? config.resetPaths.join(",") : relative(repo, folder) || "."}`, `sonar.inclusions=${files.join(",")}`,
      `sonar.typescript.tsconfigPaths=${tsconfig}`, "sonar.javascript.createTSProgramForOrphanFiles=false", "sonar.javascript.node.maxspace=8192",
      await coverage(subject, folder, temp), ...(pr ? [`sonar.pullrequest.key=${pr.number}`, `sonar.pullrequest.branch=${pr.branch}`,
        "sonar.pullrequest.base=main", `sonar.scm.revision=${pr.commit}`] : ["sonar.branch.name=main"])];
    if ([repo, ...properties].some((text) => text.includes(settings.token))) throw new GateError("Sonar token must not appear in scan arguments");
    const result = await runCheck(repo, deadline, executable("npx"), ["--yes", "@sonar/scan", ...properties.map((value) => `-D${value}`)],
      { SONAR_TOKEN: settings.token, npm_config_offline: "false" }, subject.files ? wideScanMs : undefined);
    if (result.code !== 0 || result.broken) throw new GateError("Sonar scan failed");
    if (remember) {
      const report = readFileSync(join(scannerWork, "report-task.txt"), "utf8");
      const url = /^ceTaskUrl=(.+)$/m.exec(report)?.[1].trim();
      if (!url) throw new GateError("Scanner did not report an analysis task");
      remember(taskUrl(url, settings));
    }
  } finally {
    try { cleanScannerWork(repo); }
    finally { if (temp !== repo) rmSync(temp, { recursive: true, force: true }); }
  }
}

export function api(settings: Sonar, path: string, params: Record<string, string>) {
  const url = new URL(path, settings.host);
  url.search = new URLSearchParams(params).toString();
  return url;
}

export async function get<T>(url: URL, { token }: Sonar, deadline: number): Promise<T | undefined> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return;
  try {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: "error",
      signal: AbortSignal.timeout(Math.min(pollMs, remaining)) });
    if (response.ok) return await response.json() as T;
  } catch { /* A missing or interrupted response is not a verdict. */ }
}

async function issues(settings: Sonar, pr: Publication, deadline: number): Promise<Issue[]> {
  const all: Issue[] = [];
  const redact = (text: string) => text.replaceAll(settings.token, "[redacted]");
  for (let page = 1; ; page++) {
    const url = api(settings, "api/issues/search", { componentKeys: settings.project, pullRequest: String(pr.number),
      issueStatuses: "OPEN,CONFIRMED", p: String(page), ps: "100" });
    const found = await get<{ issues: Issue[]; paging?: { total: number } }>(url, settings, deadline);
    if (!Array.isArray(found?.issues)) throw new GateError("Sonar issues could not be read");
    for (const item of found.issues) {
      if (typeof item?.rule !== "string" || typeof item.message !== "string") throw new GateError("Invalid Sonar issue");
      all.push({ rule: redact(item.rule), line: Number.isSafeInteger(item.line) ? item.line : null, message: redact(item.message) });
    }
    if (all.length >= (found.paging?.total ?? all.length)) return all;
    if (!found.issues.length) throw new GateError("Incomplete Sonar issues");
  }
}

/** The id of the finished analysis, or undefined while SonarQube is still working on it. */
export async function analysisOf(settings: Sonar, task: URL, deadline: number): Promise<string | undefined> {
  const result = await get<{ task?: { status?: string; analysisId?: string } }>(task, settings, deadline);
  if (result?.task?.status === "FAILED" || result?.task?.status === "CANCELED") throw new GateError("Sonar analysis failed");
  if (result?.task?.status === "SUCCESS" && typeof result.task.analysisId === "string") return result.task.analysisId;
}

async function waitForGate(settings: Sonar, task: URL, pr: Publication, deadline: number, interval: number, strict: boolean): Promise<StepResult> {
  let analysisId: string | undefined;
  while (Date.now() < deadline) {
    analysisId ??= await analysisOf(settings, task, deadline);
    if (analysisId) {
      const result = await get<{ projectStatus?: { status?: string } }>(api(settings, "api/qualitygates/project_status", { analysisId }), settings, deadline);
      const status = result?.projectStatus?.status;
      if (status === "NONE") throw new GateError("Sonar analysis has no quality gate");
      const found = status === "ERROR" || (status === "OK" && strict) ? await issues(settings, pr, deadline) : [];
      if (status === "ERROR" || found.length) return { verdict: "HALT" as const, counterexample: { check: "SonarQube", issues: found } };
      if (status === "OK") return { verdict: "PROCEED" as const, gateCommit: pr.commit };
    }
    await sleep(Math.max(0, Math.min(interval, deadline - Date.now())));
  }
  throw new GateError("Sonar quality gate did not answer before the deadline");
}

export async function qualityGate(subject: Subject, settings: Sonar, pr: Publication, dir: string, interval = pollMs) {
  const identity = [settings.host.href, settings.organization, settings.project, pr.number, pr.commit];
  const key = `sonar-${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}.json`;
  const saved = readJson<{ task: string }>(join(dir, key));
  let task = saved ? taskUrl(saved.task, settings) : undefined;
  if (!task) await scan(subject, settings, pr, (url) => { saveJson(dir, key, { task: url.href }); task = url; });
  if (!task) throw new GateError("Missing Sonar analysis task");
  return waitForGate(settings, task, pr, Math.min(subject.deadline, Date.now() + maxWaitMs), interval, subject.strict ?? false);
}
