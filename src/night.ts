import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { JsonObject } from "@future-agi/omega-core";
import { env, loadTarget, targetRepoDir, type TargetConfig } from "./config.ts";
import { openCrew } from "./crew.ts";
import { stopLeftoverAgent } from "./crew-agent.ts";
import { readJson, saveJson, type Job } from "./crew-queue.ts";
import { cleanUpRule } from "./clean-up.ts";
import { createCrewSteps, createSweepJobs } from "./crew-steps.ts";
import { supports } from "./crew-workflow.ts";
import { hasCode } from "./durable-file.ts";
import { acquireLock, type RunLock } from "./lock.ts";
import { readLog, type LogEntry } from "./log.ts";
import { listTargets } from "./manifest.ts";
import { findingId as findingPattern } from "./proof-checks.ts";
import { writeReport } from "./report.ts";
import { plural } from "./report-view.ts";
import { fixOutcome, logOpened } from "./night-fixes.ts";

type Run = { target: string; commit: string | null; startedAt: string; hours: number; finished?: true };
type Crew = ReturnType<typeof openCrew>;
const hourMs = 3_600_000;
const runName = (ms: number) => new Date(ms).toISOString().replace("T", "-").replaceAll(":", "-").slice(0, -1);
const metadata = (dir: string) => readJson<Run>(join(dir, "run.json"));
const dataOf = (entry: LogEntry) => entry.data as JsonObject | null;

function entries(dir: string) {
  try { return readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if (hasCode(error, "ENOENT")) return []; throw error; }
}

function newest(root: string, target: string) {
  const dirs = entries(root).filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.\d{3}$/.test(entry.name));
  for (const name of dirs.map(({ name }) => name).sort((a, b) => b.localeCompare(a, "en"))) {
    const dir = join(root, name);
    const run = metadata(dir);
    if (run?.target === target && !run.finished) return dir;
  }
}

function newRun(root: string, config: TargetConfig) {
  const raw = env("HOURS");
  const hours = Number(raw);
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim()) || hours <= 0 || !Number.isFinite(hourMs * hours)) {
    throw new Error("HOURS must be a positive decimal number");
  }
  mkdirSync(root, { recursive: true });
  for (let ms = Date.now(); ; ms++) {
    const dir = join(root, runName(ms));
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (hasCode(error, "EEXIST")) continue; throw error; }
    const lock = acquireLock(dir);
    const run: Run = { target: config.name, commit: config.commit ?? null, startedAt: lock.owner.startedAt, hours };
    try { saveJson(dir, "run.json", run); }
    catch (error) { lock.release(); throw error; }
    return { dir, lock, run, resumed: false };
  }
}

function openRun(root: string, config: TargetConfig, resumeOnly: boolean) {
  for (;;) {
    const dir = newest(root, config.name);
    if (!dir) return resumeOnly ? undefined : newRun(root, config);
    const lock = acquireLock(dir);
    let run: Run | undefined;
    try {
      run = metadata(dir);
      if (run && !run.finished) return { dir, lock, run, resumed: true };
    } finally {
      // Another process may have finalized the run before we took its lock.
      if (!run || run.finished) lock.release();
    }
  }
}

function journal(crew: Crew, history: LogEntry[]) {
  const append = (type: string, text: string, data?: JsonObject) => crew.log.append({ role: "crew", type, text, data });
  const key = (type: string, data: JsonObject | null) => JSON.stringify([type,
    type === "fix-opened" ? data?.url : type === "closed" || type === "fix-merged" ? data?.findingId : data?.jobId ?? data?.findingId]);
  const seen = new Set(history.map((entry) => key(entry.type, dataOf(entry))));
  let findings = history.reduce((n, entry) => n + (entry.type === "finding" ? 1 :
    entry.type === "private-findings" ? Number(dataOf(entry)?.count ?? 0) : 0), 0);
  let unknown = history.some(({ type }) => type === "not-tested");
  function once(type: string, text: string, data: JsonObject) {
    const id = key(type, data);
    if (seen.has(id)) return;
    append(type, text, data);
    seen.add(id);
    if (type === "finding") findings++;
    if (type === "private-findings") findings += Number(data.count);
    if (type === "not-tested") unknown = true;
  }
  return { append, once, get findings() { return findings; }, get unknown() { return unknown; } };
}

type Journal = ReturnType<typeof journal>;

/** Hunting for bugs and cleaning up what SonarQube reports. DUTY=hunt or DUTY=clean-up keeps the crew to one of them. */
function duties() {
  const duty = process.env.DUTY || "both";
  if (!["both", "hunt", "clean-up"].includes(duty)) throw new Error("DUTY must be hunt, clean-up or both");
  return { hunt: duty !== "clean-up", cleanUp: duty !== "hunt" };
}

// Verification publishes files before the workflow checkpoints. Recover even those orphaned by a crash.
function publishFindings(dir: string, crew: Crew, log: Journal, canFix: boolean) {
  const findings: string[] = [];
  const folder = join(dir, "findings");
  for (const { name } of entries(folder)) {
    const findingId = name.replace(/\.json$/, "");
    if (findingId === name || !findingPattern.test(findingId)) continue;
    const record = readJson<{ function: string; file: string; rule: string; private?: boolean; issues?: unknown[] }>(join(folder, name));
    if (!record || record.private) continue;
    if (canFix) crew.queue.add([{ id: `fix-${findingId}-1`, kind: "fix", findingId, attempt: 1 }]);
    if (record.rule === cleanUpRule) {
      const issues = record.issues?.length ?? 0;
      log.once("clean-up", `${findingId}: ${plural(issues, "SonarQube issue")} in ${record.function}`,
        { findingId, function: record.function, file: record.file, issues });
      continue;
    }
    log.once("finding", `${findingId}: ${record.function} violates ${record.rule}`,
      { findingId, function: record.function, file: record.file, rule: record.rule });
    if (!crew.queue.findings.has(findingId)) findings.push(findingId);
  }
  return findings;
}

function failJob(crew: Crew, log: Journal, job: Job, reason: string, findings: string[]) {
  log.once("job-failed", `${job.kind} job ${job.id} failed: ${reason}`, { jobId: job.id, reason });
  log.once("not-tested", reason, { jobId: job.id, reason });
  crew.queue.finish({ id: job.id, failed: true, findings });
}

function recoverActive(dir: string, crew: Crew, log: Journal, history: LogEntry[], findings: string[], deadline: number) {
  const job = crew.queue.active;
  const repeated = job && history.some((entry) => entry.type === "restart" && dataOf(entry)?.jobId === job.id);
  log.append("restart", job ? `Restarted with active ${job.kind} job ${job.id}` : "Restarted with no active job",
    { jobId: job?.id ?? null });
  if (job && (repeated || Date.now() >= deadline)) {
    logOpened(dir, job, log);
    failJob(crew, log, job, repeated ? "Still active after the previous restart" : "Run deadline reached", findings);
  }
}

async function runJob(dir: string, crew: Crew, log: Journal, deadline: number, canFix: boolean) {
  let completed: Awaited<ReturnType<Crew["runNext"]>>;
  try { completed = await crew.runNext(deadline); }
  catch (error) {
    const job = crew.queue.active;
    if (!job) throw error;
    // Do not copy exception messages from target code or future fix steps into the log.
    logOpened(dir, job, log);
    failJob(crew, log, job, "Job execution threw", publishFindings(dir, crew, log, canFix));
    return true;
  }
  if (!completed) return false;
  const { job, result } = completed;
  const findings = publishFindings(dir, crew, log, canFix);
  if (typeof result.privateCount === "number" && result.privateCount > 0) {
    log.once("private-findings", `${result.privateCount} private finding(s)`, { jobId: job.id, count: result.privateCount });
  }
  if (result.verdict === "UNKNOWN" && job.kind !== "fix") {
    const reason = job.kind === "sonar" && typeof result.reason === "string" ? result.reason : "Job checks were inconclusive";
    log.once("not-tested", reason, { jobId: job.id, reason, count: result.unknownCount ?? 1 });
  }
  if (job.kind === "sonar" && result.verdict === "PROCEED") {
    const { open, inReach, functions, files, picked, leftAlone, gone, left } = result;
    log.once("sonar-round", `SonarQube: ${String(open)} open issues in ${String(files)} files of fork main, ${String(inReach)} in reach`,
      { jobId: job.id, open, inReach, functions, files, picked, leftAlone, gone, left });
  }
  logOpened(dir, job, log);
  crew.queue.finish({ id: job.id, findings, ...fixOutcome(job, result, log, canFix) });
  return true;
}

async function runLoop(dir: string, crew: Crew, log: Journal, deadline: number, canFix: boolean) {
  const heartbeat = setInterval(() => {
    const data = { done: crew.queue.done, waiting: crew.queue.pending, findings: log.findings, step: crew.currentStep };
    log.append("heartbeat", `${data.done} jobs done, ${data.waiting} waiting, ${data.findings} findings; step: ${data.step ?? "idle"}`, data);
  }, 60_000);
  try {
    while (Date.now() < deadline) {
      if (!await runJob(dir, crew, log, deadline, canFix)) await sleep(Math.min(5_000, Math.max(0, deadline - Date.now())));
    }
  } finally { clearInterval(heartbeat); }
}

function handleSignals(lock: RunLock, log: Journal) {
  const stop = (signal: "SIGINT" | "SIGTERM", code: number) => {
    try { log.append("signal", `Interrupted by ${signal}`, { signal }); }
    finally { lock.release(); process.exit(code); }
  };
  const interrupt = () => stop("SIGINT", 130);
  const terminate = () => stop("SIGTERM", 143);
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  return () => { process.off("SIGINT", interrupt); process.off("SIGTERM", terminate); };
}

export async function runNight({ resumeOnly }: { resumeOnly: boolean }): Promise<number> {
  const config = loadTarget(env("TARGET"));
  const { hunt, cleanUp } = duties();
  const opened = openRun(process.env.RUNS_DIR || "runs", config, resumeOnly);
  if (!opened) { console.error(`No unfinished run for ${config.name}`); return 2; }
  const { dir, lock, run, resumed } = opened;
  let unlisten: (() => void) | undefined;
  try {
    stopLeftoverAgent(dir);
    const repo = targetRepoDir(config.name);
    const steps = createCrewSteps(config);
    const crew = openCrew(dir, repo, config, steps, undefined, { hunt, cleanUp });
    const history = readLog(dir);
    const log = journal(crew, history);
    const gate = steps.gate;
    if (gate) steps.gate = (input, context) => {
      // open_pr has already saved its receipt before the potentially long Sonar wait.
      logOpened(dir, context.job, log);
      return gate(input, context);
    };
    unlisten = handleSignals(lock, log);
    const deadline = Date.parse(run.startedAt) + run.hours * hourMs;
    const canFix = config.fork !== undefined && supports("fix", steps); // without a fork there is no place for a fix
    if (!history.some(({ type }) => type === "start")) {
      const functions = listTargets(repo, config).length;
      const duty = hunt && cleanUp ? "both" : hunt ? "hunt" : "clean-up";
      log.append("start", `${run.target} at ${run.commit ?? "unrecorded commit"}: ${run.hours} hours, ${functions} functions, duty: ${duty}`,
        { target: run.target, commit: run.commit, hours: run.hours, functions, startedAt: run.startedAt, duty });
    }
    if (hunt && !crew.queue.hasSweep && Date.now() < deadline) crew.queue.add(await createSweepJobs(config));
    if (resumed) recoverActive(dir, crew, log, history, publishFindings(dir, crew, log, canFix), deadline);
    await runLoop(dir, crew, log, deadline, canFix);
    const incomplete = crew.queue.pending > 0 || !crew.queue.done;
    if (incomplete) log.once("not-tested", "Run deadline reached before checks were completed", { reason: "Run deadline reached" });
    const verdict = log.findings ? "HALT" : log.unknown ? "UNKNOWN" : "PROCEED";
    log.append("run-result", verdict, { verdict });
    log.append("end", `Run ended: ${crew.queue.done} jobs done, ${log.findings} findings`);
    await writeReport(dir);
    saveJson(dir, "run.json", { ...run, finished: true });
    return 0;
  } finally { unlisten?.(); lock.release(); }
}
