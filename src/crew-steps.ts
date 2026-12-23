import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { targetRepoDir, type TargetConfig } from "./config.ts";
import type { Job } from "./crew-queue.ts";
import type { CrewStep, StepContext, StepResult, StepTable } from "./crew-workflow.ts";
import { createPickStep } from "./clean-up.ts";
import { createFixStep } from "./fix.ts";
import { createProveStep } from "./prove.ts";
import { createGateSteps } from "./gate.ts";
import { listTargets } from "./manifest.ts";
import { adapterList, isLimits, isSuspect } from "./rules.ts";
import { createReadSonarStep } from "./sonar-issues.ts";
import { startWorker, type Suspect, type WorkerJob, type WorkerResult } from "./run-worker.ts";
import { isPrivate } from "./verify-source.ts";
import { verify } from "./verify.ts";

const batchSize = 40;
const workerTimeoutMs = 20_000;
const deepBudgetMs = 60_000;
const adaptersPath = (name: string) => fileURLToPath(new URL(`../targets/${name}/adapters.mjs`, import.meta.url));
type Worker = ReturnType<typeof startWorker>;
type FrontJob = Extract<WorkerJob, { rule: "front-text" }>;
type Reasons = Record<string, number>;

function sweepJob(name: string, payload: NonNullable<Job["payload"]>): Job {
  const key = createHash("sha256").update(JSON.stringify([name, payload])).digest("hex");
  return { id: `sweep-${key}`, kind: "sweep", payload };
}

export async function createSweepJobs(config: TargetConfig): Promise<Job[]> {
  const repo = targetRepoDir(config.name);
  const adapters = adaptersPath(config.name);
  const jobs = existsSync(adapters) ? (await adapterList(adapters)).map(({ file, name: fn }) =>
    sweepJob(config.name, { adapter: { file, fn } })) : [];
  const functions = listTargets(repo, config).map(({ file, fn, limits }) => ({ file: relative(repo, file), fn, limits }));
  const ordered = [...functions.filter(({ limits }) => limits.length), ...functions.filter(({ limits }) => !limits.length)];
  for (let i = 0; i < ordered.length; i += batchSize) {
    jobs.push(sweepJob(config.name, { functions: ordered.slice(i, i + batchSize) }));
  }
  return jobs;
}

function location(value: unknown): value is { file: string; fn: string } {
  return !!value && typeof value === "object" && "file" in value && typeof value.file === "string" &&
    "fn" in value && typeof value.fn === "string";
}

function frontJob(value: unknown): FrontJob | undefined {
  if (location(value) && "limits" in value && isLimits(value.limits)) {
    return { rule: "front-text", file: value.file, fn: value.fn, limits: value.limits };
  }
}

function workerJobs(job: Job, adapters: string): (WorkerJob | undefined)[] {
  const { adapter, functions } = job.payload ?? {};
  if (adapter !== undefined) return [location(adapter) ? { rule: "chunks", file: adapter.file, fn: adapter.fn, adapters } : undefined];
  return Array.isArray(functions) ? functions.map(frontJob) : [undefined];
}

function untested(reply: WorkerResult): string | undefined {
  if (reply.status === "UNKNOWN") return reply.reason;
  if (reply.status === "HALT" && reply.interrupted) return "call timed out";
  if (reply.status === "PROCEED" && "checked" in reply && !reply.checked) return "front-text rule did not apply";
}

async function sweep(worker: Worker, jobs: (WorkerJob | undefined)[], deadline: number) {
  const suspects: Suspect[] = [];
  const reasons = new Map<string, number>();
  for (const job of jobs) {
    const remaining = Math.min(workerTimeoutMs, deadline - Date.now());
    let reason = job ? "job deadline reached" : "invalid sweep subject";
    if (job && remaining > 0) {
      const reply = await worker.run(job, { timeoutMs: remaining });
      if (reply.status === "HALT") suspects.push(...reply.suspects);
      reason = untested(reply) ?? "";
    }
    if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return { suspects, reasons: Object.fromEntries(reasons) as Reasons };
}

const probe = fc.record({
  marker: fc.integer({ min: 100, max: 999_999 }),
  noise: fc.array(fc.constantFrom("[1]", "a", "b", "{x}", "(", '"q"', "#", "é", "😀"), { minLength: 1, maxLength: 4 }),
  format: fc.constantFrom<(n: number) => string>(
    (n) => `https://a.b/${n}`, (n) => `answer: ${n}`, (n) => `{"a":${n}}`,
    (n) => `\`\`\`json\n{"a":${n}}\n\`\`\``, (n) => `<b>${n}</b>`,
  ),
}).map(({ marker, noise, format }) => ({ piece: `${noise.join(" ")} `, tail: format(marker), marker }));

async function explore(worker: Worker, job: Job, deadline: number) {
  const subject = frontJob(job.payload);
  const seed = job.payload?.seed;
  const empty: Suspect[] = [];
  if (!subject || typeof seed !== "number" || !Number.isSafeInteger(seed)) {
    return { suspects: empty, reasons: { "invalid deep subject or seed": 1 } as Reasons };
  }
  let checked = 0;
  let completed = false;
  for (let batch = 0; ; batch++) {
    const remaining = deadline - Date.now();
    // Avoid starting another batch right at the end of the timebox.
    if (remaining <= (completed ? 50 : 0)) break;
    const probes = await fc.sample(probe, { seed: Int32Array.of(seed + batch)[0], numRuns: 8 });
    const timeoutMs = Math.min(deadline - Date.now(), workerTimeoutMs);
    if (timeoutMs <= 0) break;
    const reply = await worker.run({ ...subject, probes }, { timeoutMs });
    if (reply.status === "HALT") return { suspects: reply.suspects, reasons: (reply.interrupted ? { "call timed out": 1 } : {}) as Reasons };
    // The end of the timebox cut off the last batch. The finished ones still count.
    if (reply.status === "UNKNOWN" && completed && Date.now() >= deadline) break;
    if (reply.status === "UNKNOWN") return { suspects: empty, reasons: { [reply.reason]: 1 } as Reasons };
    completed = true;
    if ("checked" in reply) checked += reply.checked;
  }
  const reason = completed ? "front-text rule did not apply" : "job deadline reached";
  return { suspects: empty, reasons: (checked ? {} : { [reason]: 1 }) as Reasons };
}

const count = (reasons: Reasons) => Object.values(reasons).reduce((sum, n) => sum + n, 0);

function withWorker(repoDir: string, config: TargetConfig,
  run: (worker: Worker, context: StepContext) => Promise<{ suspects: Suspect[]; reasons: Reasons }>,
  checkpoint: (suspects: Suspect[], reasons: Reasons, context: StepContext) => Promise<StepResult>): CrewStep {
  return async (_input, context) => {
    const worker = startWorker(repoDir, config);
    try {
      const { suspects, reasons } = await run(worker, context);
      return await checkpoint(suspects, reasons, context);
    } finally { worker.close(); }
  };
}

function replayReasons(reasons: Reasons, unknownCount: number): Reasons {
  return unknownCount ? { ...reasons, "verification inconclusive": unknownCount } : reasons;
}

export function createCrewSteps(config: TargetConfig): StepTable {
  const repoDir = targetRepoDir(config.name);
  const adapters = adaptersPath(config.name);
  const confirm = (suspects: Suspect[], { dir, deadline }: StepContext) => verify(suspects, dir, {
    repoDir, config, adapters, timeoutMs: workerTimeoutMs, deadline: performance.now() + (deadline - Date.now()),
    // Confirm first; optional shrinking should not consume the remaining night on a single witness.
    shrinkBudgetMs: Math.min(workerTimeoutMs, Math.max(0, (deadline - Date.now()) / 5)),
  });
  async function checkpoint(suspects: Suspect[], reasons: Reasons, context: StepContext): Promise<StepResult> {
    // If any witness is sensitive, verify the whole batch before checkpointing, so related witnesses stay together.
    if (suspects.some(({ file, fn }) => isPrivate(file, fn))) {
      const saved = await confirm(suspects, context);
      return { verdict: "PROCEED", ...saved, unknownCount: saved.unknownCount + count(reasons),
        unknownReasons: replayReasons(reasons, saved.unknownCount), suspects: [] };
    }
    return { verdict: "PROCEED", suspects, unknownCount: count(reasons), unknownReasons: reasons };
  }
  async function verifyAndRecord(input: StepResult, context: StepContext, final = false): Promise<StepResult> {
    const suspects = Array.isArray(input.suspects) ? input.suspects.filter(isSuspect) as Suspect[] : [];
    const saved = await confirm(suspects, context);
    const unknownCount = saved.unknownCount + (typeof input.unknownCount === "number" ? input.unknownCount : 0);
    const unknownReasons = replayReasons((input.unknownReasons ?? {}) as Reasons, saved.unknownCount);
    return { verdict: final && unknownCount ? "UNKNOWN" : "PROCEED", unknownCount, unknownReasons,
      ids: [...(Array.isArray(input.ids) ? input.ids : []), ...saved.ids],
      privateCount: saved.privateCount + (typeof input.privateCount === "number" ? input.privateCount : 0) };
  }
  return {
    fuzz: withWorker(repoDir, config, (worker, { job, deadline }) => sweep(worker, workerJobs(job, adapters), deadline), checkpoint),
    deep: withWorker(repoDir, config, (worker, { job, deadline }) =>
      explore(worker, job, Math.min(deadline, Date.now() + deepBudgetMs)), checkpoint),
    // verify() already publishes confirmed findings; record preserves those IDs without replaying witnesses.
    verify: verifyAndRecord,
    record: (input, context) => verifyAndRecord(input, context, true),
    fix: createFixStep(config),
    prove: createProveStep(config),
    // Targets without a fork can test locally, but do not have a publication workflow.
    ...(config.fork !== undefined && { ...createGateSteps(config), read_sonar: createReadSonarStep(config), pick: createPickStep(config) }),
  };
}
