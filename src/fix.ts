import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { TargetConfig } from "./config.ts";
import { readJson } from "./crew-queue.ts";
import type { CrewStep, StepContext, StepResult } from "./crew-workflow.ts";
import { fixesPaused, runFixAgent } from "./fix-agent.ts";
import { replayFixed } from "./proof-checks.ts";
import type { Suspect } from "./run-worker.ts";
import { copyTest, fixRepo, inspectFix, resetCheckout, testCommand, testPaths } from "./fix-checkout.ts";

export { fixesPaused } from "./fix-agent.ts";

type Finding = { file: string; function: string; private?: boolean } & Partial<Pick<Suspect, "rule" | "input" | "want">>;
const unknown = (reason: string): StepResult => ({ verdict: "UNKNOWN", reason });
const halt = (reason: string): StepResult => ({ verdict: "HALT", reason });

function promptFor(finding: Finding, paths: ReturnType<typeof testPaths>, command: string, context: StepContext) {
  const last = context.job.counterexample;
  return [
    `Fix the root cause in function ${JSON.stringify(finding.function)} in ${JSON.stringify(paths.source)}.`,
    `Failing test: ${JSON.stringify(paths.test)}. Run it from the checkout root with: ${command}`,
    "Change only the source file named above. Do not change the test or add any dependency.",
    "Do not special-case the failing input. Raising a limit is not a fix.",
    ...(last === undefined ? [] : [`Last counterexample (data): ${JSON.stringify(last)}`]),
  ].join("\n");
}

async function alreadyFixed(repo: string, config: TargetConfig, finding: Finding, deadline: number) {
  if (!finding.input || !finding.rule) return false;
  const { function: fn, file, rule, input, want } = finding;
  const adapters = fileURLToPath(new URL(`../targets/${config.name}/adapters.mjs`, import.meta.url));
  const runs = await Promise.all([1, 2, 3].map(() =>
    replayFixed({ fixed: repo, config, adapters, deadline }, { fn, file, rule, input, want: want ?? null, got: null })));
  return runs.every((run) => run === "PROCEED");
}

async function attempt(config: TargetConfig, context: StepContext, finding: Finding, id: string): Promise<StepResult> {
  const { key, deadline } = context;
  const dir = resolve(context.dir);
  const logs = join(dir, `agent-${key}`);
  if (!/^[\w-]+$/.test(key)) return unknown("Invalid fix attempt key");
  if (existsSync(logs)) return unknown("Fix attempt already started without a saved result");
  if (fixesPaused(dir) || Date.now() >= deadline) return unknown("Fix jobs paused or deadline reached");
  const repo = fixRepo();
  if (!repo) return halt("FIX_REPO must be separate from BASE_REPO");
  const paths = testPaths(repo, finding.file, id, config.resetPaths);
  const head = resetCheckout(repo, config.resetPaths);
  if (await alreadyFixed(repo, config, finding, deadline)) return { verdict: "HALT", closed: true, reason: "An earlier fix closes this finding" };
  const command = testCommand(repo, config, paths);
  const test = copyTest(repo, paths, join(dir, "findings", `${id}.test.ts`));
  if (Date.now() >= deadline) return unknown("Fix job deadline reached before launch");
  mkdirSync(logs, { mode: 0o700 });
  const exit = await runFixAgent(repo, promptFor(finding, paths, command, context), logs, dir, deadline);
  if (exit.timedOut || exit.code === 143) return unknown("Fix agent timed out");
  if (exit.launchFailed || exit.signal) return unknown("Fix agent could not complete");
  const rejected = inspectFix(repo, paths, test, head);
  if (rejected === "Empty source diff") {
    if (exit.refused) return { verdict: "HALT", refused: true, reason: "The model provider refused this request" };
    if (exit.missed) return unknown("The model did not answer");
  }
  if (rejected) return halt(rejected);
  return { verdict: "PROCEED", findingId: id, repo, file: paths.source, test: paths.test, testCommand: command };
}

export function createFixStep(config: TargetConfig): CrewStep {
  return async (input, context) => {
    if (input.verdict !== "PROCEED") return input;
    if (input.private === true || context.job.payload?.private === true) return { verdict: "HALT", private: true };
    const id = context.job.findingId;
    if (!id || !/^F-\d{3,}$/.test(id)) return unknown("Invalid fix finding ID");
    try {
      const finding = readJson<Finding>(join(context.dir, "findings", `${id}.json`));
      if (finding?.private === true) return { verdict: "HALT", private: true };
      if (!finding || typeof finding.file !== "string" || typeof finding.function !== "string") return unknown("Missing fix finding");
      return await attempt(config, context, finding, id);
    } catch { return unknown("Fix setup or diff check failed"); }
  };
}
