import { join } from "node:path";
import type { JsonObject } from "@future-agi/omega-core";
import { readJson, type Job } from "./crew-queue.ts";
import type { StepResult } from "./crew-workflow.ts";
import { findingId as findingPattern } from "./proof-checks.ts";

type Journal = { once(type: string, text: string, data: JsonObject): void };
const maxUnclear = 8;
const maxUnclearCleanUps = 2; // there is always another function to clean

export function logOpened(dir: string, job: Job, log: Journal) {
  if (job.kind !== "fix" || !job.findingId) return;
  const result = job.publication ?? readJson<StepResult>(join(dir, "steps", `${job.id}-open_pr-${job.attempt ?? 1}.json`));
  if (result?.private !== true && typeof result?.url === "string") {
    log.once("fix-opened", `Opened fix for ${job.findingId}`, { findingId: job.findingId, url: result.url });
  }
}

function unclearFix(job: Job, result: StepResult, log: Journal) {
  const { id: jobId, findingId, attempt = 1 } = job;
  const unclear = (typeof job.payload?.unclear === "number" ? job.payload.unclear : 0) + 1;
  const reason = typeof result.reason === "string" ? result.reason : "No answer";
  log.once("fix-unclear", `Fix ${attempt} for ${findingId} has no verdict: ${reason}`, { jobId, findingId: findingId!, attempt, reason });
  if (unclear > (findingId!.startsWith("C-") ? maxUnclearCleanUps : maxUnclear)) {
    log.once("needs-human", `${findingId} needs a human`, { jobId, findingId: findingId!, reason });
    return { needsHuman: findingId };
  }
  const { verdict: _verdict, reason: _reason, ...publication } = result;
  return { retry: { ...job, id: `fix-${findingId}-${attempt}-again-${unclear}`, payload: { ...job.payload, unclear },
    ...(typeof publication.url === "string" && { publication }) } };
}

function merged(findingId: string, result: StepResult, log: Journal) {
  if (typeof result.url !== "string") return {};
  log.once("fix-merged", `Merged fix for ${findingId}`, { findingId, url: result.url });
  if (result.mainScanFailed === true) log.once("main-scan-failed", "Sonar scan of fork main failed", { findingId });
  const closes = Array.isArray(result.closes) ? result.closes.filter((id): id is string => typeof id === "string" && findingPattern.test(id)) : [];
  for (const id of closes) log.once("closed", `${id} is closed by an earlier fix`, { findingId: id });
  return { closes: [findingId, ...closes] };
}

export function fixOutcome(job: Job, result: StepResult, log: Journal, canFix: boolean):
  { retry?: Job; needsHuman?: string; closes?: string[] } {
  if (!canFix || job.kind !== "fix" || !job.findingId || result.private === true) return {};
  const { id: jobId, findingId, attempt = 1 } = job;
  if (result.verdict === "PROCEED") return merged(findingId, result, log);
  if (result.verdict === "UNKNOWN") return unclearFix(job, result, log);
  if (result.closed === true) {
    log.once("closed", `${findingId} is closed by an earlier fix`, { findingId });
    return { closes: [findingId] };
  }
  if (result.refused === true) {
    const reason = typeof result.reason === "string" ? result.reason : "The model provider refused this request";
    log.once("needs-human", `${findingId} needs a human`, { jobId, findingId, reason });
    return { needsHuman: findingId };
  }
  const { counterexample } = result;
  log.once("fix-rejected", `Fix ${attempt} rejected for ${findingId}`,
    { jobId, findingId, attempt, ...(counterexample !== undefined && { counterexample }) });
  if (attempt >= 3) {
    log.once("needs-human", `${findingId} needs a human`, { jobId, findingId, reason: "Three rejected fixes" });
    return { needsHuman: findingId };
  }
  const payload = { ...job.payload, unclear: 0 };
  return { retry: { ...job, id: `fix-${findingId}-${attempt + 1}`, attempt: attempt + 1, payload, counterexample, publication: undefined } };
}
