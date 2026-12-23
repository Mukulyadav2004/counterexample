import { randomInt, randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { TargetConfig } from "./config.ts";
import { openQueue, type Job } from "./crew-queue.ts";
import { runWorkflow, supports, type StepTable } from "./crew-workflow.ts";
import { fixesPaused } from "./fix.ts";
import type { ModelOptions } from "./local-model.ts";
import { openLog } from "./log.ts";
import { roles, said, subjectOf } from "./roles.ts";
import { createScout, recordTried } from "./scout.ts";

const maxLostRounds = 3;
const lastLookMs = 14 * 60_000;
const defaultDuties = { hunt: true, cleanUp: false };

const isCleanUp = (job: Job) => job.kind === "fix" && job.findingId?.startsWith("C-") === true;

/** Open under the run lock. The host calls runNext and finishes jobs with its retry/finding policy. */
export function openCrew(dir: string, repo: string, config: Pick<TargetConfig, "sources">,
  steps: StepTable, model?: ModelOptions, duties: { hunt: boolean; cleanUp: boolean } = defaultDuties) {
  const log = openLog(dir);
  const queue = openQueue(dir);
  const scout = createScout(dir, repo, config, log, model);
  let cleanUp = duties.cleanUp && supports("sonar", steps);
  let lostRounds = 0;
  let lastLook = false;
  const nextRound = (payload?: Job["payload"]): Job => ({ id: `sonar-${queue.rounds + 1}`, kind: "sonar", payload });
  async function startNext(deadline: number) {
    if (Date.now() >= deadline) return;
    // The night ends with one more look at SonarQube, so that the report shows what is really gone.
    if (cleanUp && !lastLook && !queue.active && queue.rounds && deadline - Date.now() < lastLookMs) {
      lastLook = true;
      cleanUp = false;
      queue.add([nextRound({ last: true })]);
      return queue.startNext(({ kind }) => kind === "sonar");
    }
    const eligible = (job: Job) => job.kind !== "fix" || !(fixesPaused(dir) || (lastLook && isCleanUp(job)));
    let job = queue.startNext(eligible);
    if (!job && cleanUp && !queue.waiting(isCleanUp)) {
      queue.add([nextRound()]);
      job = queue.startNext(eligible);
    }
    if (!job && duties.hunt && supports("deep", steps)) {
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
    let before: string | undefined;
    // Three rounds in a row without an answer from SonarQube, or a round with nothing to pick, end the clean-up duty.
    if (job.kind === "sonar" && ++lostRounds >= maxLostRounds) cleanUp = false;
    try {
      const result = await runWorkflow({ job, dir, deadline }, steps, (step) => {
        const role = roles[step];
        currentStep = step;
        log.append({ role, type: "step", text: `${step}: ${subjectOf(job)}${before && before !== role ? `, handed over by ${before}` : ""}`,
          data: { jobId: job.id, step, from: before ?? null } });
        before = role;
      }, (step, kept) => {
        currentStep = step;
        log.append({ role: "crew", type: "resumed",
          text: `resumed ${job.id} at ${step}, ${kept} finished steps kept, 0 repeated` });
      }, (step, decided) => {
        const text = said(step, decided);
        if (text) log.append({ role: roles[step], type: "said", text: `${subjectOf(job)}: ${text}`, data: { jobId: job.id, step, verdict: decided.verdict } });
      });
      if (job.kind === "sonar" && result.verdict === "PROCEED") {
        lostRounds = 0;
        cleanUp = duties.cleanUp && !lastLook && Array.isArray(result.picked) && result.picked.length > 0;
      }
      return { job, result };
    } finally { currentStep = null; }
  }
  return { queue, log, startNext, runNext, get currentStep() { return currentStep; } };
}
