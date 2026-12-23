import { join } from "node:path";
import type { TargetConfig } from "./config.ts";
import type { CrewStep, StepResult } from "./crew-workflow.ts";
import { testPaths } from "./fix-checkout.ts";
import { findingId } from "./proof-checks.ts";
import { inScope } from "./sonar-issues.ts";
import { checkoutCommit, closePull, GateError, guardedRepo, mergePull, openPull, publication } from "./gate-pr.ts";
import { cleanScannerWork, qualityGate, scan, sonar } from "./gate-sonar.ts";
import { once } from "./steps.ts";

export function createGateSteps(config: TargetConfig, options: { pollMs?: number } = {}) {
  const guarded = (fallback: string, run: (repo: string, ...args: Parameters<CrewStep>) => ReturnType<CrewStep>): CrewStep =>
    async (input, context) => {
      if (input.verdict !== "PROCEED") return input;
      if (input.private === true || context.job.payload?.private === true) return { verdict: "HALT", private: true };
      try {
        const repo = guardedRepo(config, input);
        if (Date.now() >= context.deadline) throw new GateError("Fix job deadline reached");
        return await run(repo, input, context);
      } catch (error) {
        // Never persist subprocess output, HTTP error bodies or exception details from dependencies.
        return { ...input, verdict: "UNKNOWN", reason: error instanceof GateError ? error.message : fallback };
      }
    };
  const subject = (repo: string, input: StepResult, deadline: number) => {
    if (typeof input.file !== "string" || typeof input.findingId !== "string" || !findingId.test(input.findingId)) {
      throw new GateError("Missing proven source or test");
    }
    const { source, test } = testPaths(repo, input.file, input.findingId, config.resetPaths);
    if (input.test !== test || input.file !== source) throw new GateError("Invalid proven paths");
    return { repo, source, test, deadline, config };
  };
  return {
    open_pr: guarded("Could not publish the proven fix", (repo, input, context) =>
      ({ ...input, ...openPull(repo, config, input, context) })),
    gate: guarded("Could not check the Sonar quality gate", async (repo, input, { dir, deadline }) => {
      const pr = publication(input);
      // SonarQube can only tell a new issue from an old one in a file that it has read on main.
      const target = { ...subject(repo, input, deadline), strict: typeof input.file === "string" && inScope(dir, input.file) };
      cleanScannerWork(repo);
      checkoutCommit(repo, pr.commit);
      const decided = await qualityGate(target, sonar(config), pr, dir, options.pollMs);
      if (decided.verdict === "HALT") closePull(repo, config.fork!, pr);
      return { ...input, ...decided };
    }),
    merge: guarded("Could not merge the pull request or refresh fork main", async (repo, input, { dir, deadline }) => {
      const pr = publication(input);
      if (input.gateCommit !== pr.commit) throw new GateError("A green quality gate is required for this commit");
      const target = subject(repo, input, deadline);
      const main = mergePull(repo, config.fork!, pr);
      // The inspector reads all of main again before the next round.
      if (inScope(dir, target.source)) return { ...input, mainScanFailed: false };
      let mainScanFailed = true;
      try {
        const { value } = await once(join(dir, "steps"), `scan-main-${pr.number}-${pr.commit}`, async () => {
          try {
            cleanScannerWork(repo);
            checkoutCommit(repo, main);
            await scan(target, sonar(config));
            return false;
          } catch { return true; }
        });
        mainScanFailed = value;
      } catch { /* A main scan or receipt failure does not undo a confirmed merge. */ }
      return { ...input, mainScanFailed };
    }),
  };
}
