import type { Job } from "./crew-queue.ts";
import type { StepName, StepResult } from "./crew-workflow.ts";
import { number, plural } from "./report-view.ts";

/** Who does which step. Every hand-over between two of them is one line in the log. */
export const roles: Record<StepName, string> = {
  fuzz: "hunter", deep: "hunter", replay: "hunter", verify: "verifier", record: "verifier",
  read_sonar: "inspector", pick: "inspector", fix: "fixer", prove: "prover", open_pr: "gatekeeper", gate: "gatekeeper", merge: "gatekeeper",
};

const size = (value: unknown) => Array.isArray(value) ? value.length : 0;
const count = (value: unknown, key: string) => {
  const n = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
  return typeof n === "number" ? n : 0;
};

export function subjectOf(job: Job) {
  return job.findingId ? `${job.findingId}, attempt ${job.attempt ?? 1}` : job.id.length > 24 ? `${job.id.slice(0, 14)}…` : job.id;
}

const good: Partial<Record<StepName, (result: StepResult) => string>> = {
  fuzz: ({ suspects }) => `${plural(size(suspects), "suspect")} to check`,
  deep: ({ suspects }) => `${plural(size(suspects), "suspect")} to check`,
  verify: ({ ids }) => `${plural(size(ids), "finding")} confirmed`,
  read_sonar: ({ open, inReach, functions }) => `SonarQube has ${number(Number(open))} open issues on fork main, ${number(Number(inReach))} of them in ${
    number(Number(functions))} functions the crew can prove`,
  pick: ({ picked }) => `${plural(size(picked), "function")} picked for a clean-up`,
  fix: () => "Tirion changed the one file it may change",
  prove: ({ counts }) => `old and new answered the same ${number(count(counts, "compared"))} inputs as they should`,
  open_pr: ({ number: pr }) => `opened pull request ${String(pr)} in the fork`,
  gate: () => "SonarQube passed it",
  merge: ({ number: pr }) => `merged pull request ${String(pr)} into fork main`,
};

function refusal(result: StepResult) {
  const example = result.counterexample;
  if (example && typeof example === "object" && !Array.isArray(example) && example.check === "SonarQube") {
    return `SonarQube refused it: ${plural(size(example.issues), "issue")}`;
  }
  if (example && typeof example === "object" && !Array.isArray(example) && "input" in example) return "refused, an answer changed";
  return typeof result.reason === "string" ? `refused: ${result.reason}` : "refused";
}

/** One plain sentence about what a step decided. Private results say nothing. */
export function said(step: StepName, result: StepResult): string | undefined {
  if (result.private === true) return undefined;
  if (result.verdict === "HALT") return result.closed === true ? "an earlier fix already covers it" : refusal(result);
  if (result.verdict === "UNKNOWN") return `no verdict: ${typeof result.reason === "string" ? result.reason : "some checks were inconclusive"}`;
  return good[step]?.(result);
}
