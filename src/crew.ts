import { randomInt, randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { TargetConfig } from "./config.ts";
import { openQueue, type Job } from "./crew-queue.ts";
import { runWorkflow, supports, type StepTable } from "./crew-workflow.ts";
import { fixesPaused } from "./fix.ts";
import type { ModelOptions } from "./local-model.ts";
import { openLog } from "./log.ts";
import { createScout, recordTried } from "./scout.ts";

/** Open under the run lock. The host calls runNext and finishes jobs with its retry/finding policy. */
export function openCrew(dir: string, repo: string, config: Pick<TargetConfig, "sources">,
  steps: StepTable, model?: ModelOptions) {
  const log = openLog(dir);
  const queue = openQueue(dir);
  const scout = createScout(dir, repo, config, log, model);
  async function startNext(deadline: number) {
    if (Date.now() >= deadline) return;
    const eligible = (job: Job) => job.kind !== "fix" || !fixesPaused(dir);
    let job = queue.startNext(eligible);
    if (!job && supports("deep", steps)) {
      const pick = await scout.pick(deadline);
      if (!pick || Date.now() >= deadline) return;
      queue.add([{ id: randomUUID(), kind: "deep", payload: { file: relative(repo, pick.file), fn: pick.fn,
        param: pick.param, limits: pick.limits, seed: randomInt(2 ** 32), triedTarget: pick.target, codeHash: pick.codeHash } }]);
      job = queue.startNext(eligible);
    }
    const { triedTarget, codeHash } = job?.payload ?? {};
    if (job?.kind === "deep" && typeof triedTarget === "string" && typeof codeHash === "string") {
      recordTried(dir, { target: triedTarget, codeHash });
    }
    return job;
  }
  let currentStep: string | null = null;
  async function runNext(deadline: number) {
    const job = await startNext(deadline);
    if (!job) return;
    try {
      const result = await runWorkflow({ job, dir, deadline }, steps, (step) => {
        currentStep = step;
        log.append({ role: "crew", type: "step", text: step, data: { jobId: job.id } });
      }, (step, kept) => {
        currentStep = step;
        log.append({ role: "crew", type: "resumed",
          text: `resumed ${job.id} at ${step}, ${kept} finished steps kept, 0 repeated` });
      });
      return { job, result };
    } finally { currentStep = null; }
  }
  return { queue, log, startNext, runNext, get currentStep() { return currentStep; } };
}
