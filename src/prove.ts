import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonValue } from "@future-agi/omega-core";
import { cleanUpRule } from "./clean-up.ts";
import { env, type TargetConfig } from "./config.ts";
import { readJson, saveJson } from "./crew-queue.ts";
import type { CrewStep, StepResult } from "./crew-workflow.ts";
import { expandCommand, git, testCommand } from "./fix-checkout.ts";
import { changedOutside } from "./function-span.ts";
import { failingOnBase, findingId, inspectPatch, ownTests, replayFixed, runCheck, type Checkout, type Evidence } from "./proof-checks.ts";
import { compareCheckouts, type Counterexample, type Counts } from "./proof-compare.ts";
import type { Suspect } from "./run-worker.ts";
import type { SonarIssue } from "./sonar-issues.ts";
import type { Verdict } from "./verify-replay.ts";

export type Finding = Omit<Suspect, "fn" | "rule"> & { id: string; function: string; private?: boolean; rule: Suspect["rule"] | typeof cleanUpRule;
  issues?: SonarIssue[]; texts?: string[] };
export type Proof = Evidence & { finding: string; verdict: Verdict; seed: number; counts: Counts; closes: string[];
  failed?: string; counterexample?: JsonValue };
type Options = { config: TargetConfig; dir: string; deadline: number; seed: number };
type Stop = { verdict: Verdict; failed: string; counterexample?: JsonValue };

const budgetMs = 30 * 60_000;
const adaptersPath = (name: string) => fileURLToPath(new URL(`../targets/${name}/adapters.mjs`, import.meta.url));
function suspectOf({ function: fn, rule, ...finding }: Finding): Suspect {
  if (rule === cleanUpRule) throw new Error("a clean-up has no failing input");
  return { ...finding, rule, fn };
}
const tail = (output: string) => output.trim().split("\n").slice(-30).join("\n").slice(-3_000);

const silenced = (diff: string) => diff.split("\n").some((line) => line.startsWith("+") && /NOSONAR|eslint-disable|biome-ignore|@ts-(?:ignore|nocheck|expect-error)/.test(line));

/** Runs a project command on the fix. A command that fails on the base as well says nothing about the fix. */
async function command(checkout: Checkout, name: string, text: string, onBase?: string): Promise<Stop | undefined> {
  const fixed = await runCheck(checkout.fixed, checkout.deadline, text);
  if (fixed.broken) return { verdict: "UNKNOWN", failed: `${name} could not run` };
  if (fixed.code === 0) return;
  if (onBase !== undefined) {
    const base = await runCheck(checkout.base, checkout.deadline, onBase);
    if (base.broken || base.code !== 0) return { verdict: "UNKNOWN", failed: `${name} fails on the base as well` };
  }
  return { verdict: "HALT", failed: name, counterexample: { check: name, output: tail(fixed.output) } };
}

async function projectChecks(checkout: Checkout, finding: Finding, counts: Counts): Promise<Stop | undefined> {
  const { base, fixed, config } = checkout;
  const paths = { source: finding.file, test: join(dirname(finding.file), `counterexample-${finding.id}.test.ts`) };
  const { typecheckCommand } = config.commands;
  if (typecheckCommand) {
    const stop = await command(checkout, "typecheck", expandCommand(fixed, config, paths, typecheckCommand),
      expandCommand(base, config, paths, typecheckCommand));
    if (stop) return stop;
  }
  const generated = await command(checkout, "generated test", testCommand(fixed, config, paths));
  if (generated) return generated;
  for (const test of ownTests(checkout, finding.file)) {
    const own = { ...paths, test };
    const stop = await command(checkout, `test ${test}`, testCommand(fixed, config, own), testCommand(base, config, own));
    if (stop) return stop;
    counts.ownTests++;
  }
}

async function replays(checkout: Checkout, finding: Finding, counts: Counts): Promise<Stop | undefined> {
  const runs = await Promise.all([1, 2, 3].map(() => replayFixed(checkout, suspectOf(finding))));
  counts.confirmed = runs.filter((run) => run === "PROCEED").length;
  if (counts.confirmed === 3) return;
  if (runs.every((run) => run === "HALT")) {
    return { verdict: "HALT", failed: "failing input", counterexample: { input: finding.input, expected: finding.want as JsonValue } };
  }
  return { verdict: "UNKNOWN", failed: "failing input could not be checked" };
}

async function checks(checkout: Checkout, finding: Finding, seed: number, counts: Counts, evidence: Evidence): Promise<Stop | undefined> {
  const changed = inspectPatch(checkout, finding.file, finding.id, evidence);
  if (changed) return { verdict: "HALT", failed: changed };
  const cleanUp = finding.rule === cleanUpRule;
  if (cleanUp) {
    const outside = changedOutside(git(checkout.fixed, "show", `HEAD:${finding.file}`), readFileSync(join(checkout.fixed, finding.file), "utf8"), finding.function);
    if (outside) return { verdict: "HALT", failed: outside, counterexample: { check: outside } };
    if (silenced(git(checkout.fixed, "diff", "HEAD", "--", finding.file))) {
      const failed = "The change silences SonarQube with a comment";
      return { verdict: "HALT", failed, counterexample: { check: failed } };
    }
  } else if (await failingOnBase(checkout, finding.id, suspectOf(finding)) !== "PROCEED") {
    return { verdict: "UNKNOWN", failed: "the finding does not fail on the base in this session" };
  }
  const stop = await projectChecks(checkout, finding, counts) ?? (cleanUp ? undefined : await replays(checkout, finding, counts));
  if (stop) return stop;
  const { base, fixed, config, adapters, deadline } = checkout;
  const counterexample: Counterexample | undefined = await compareCheckouts({ base, fixed, config, adapters, deadline, seed, counts,
    site: { file: finding.file, fn: finding.function }, input: finding.input, rule: finding.rule, texts: cleanUp ? finding.texts ?? [] : undefined });
  if (counterexample) return { verdict: "HALT", failed: "old versus new", counterexample };
}

async function alsoClosed(checkout: Checkout, finding: Finding, counts: Counts) {
  const closed: string[] = [];
  const names = readdirSync(join(checkout.dir, "findings")).filter((name) => name.endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, "en"));
  for (const name of names) {
    const other = readJson<Finding>(join(checkout.dir, "findings", name));
    if (!other || other.private || other.id === finding.id || !findingId.test(other.id) || other.rule === cleanUpRule) continue;
    counts.otherFindings++;
    if (await replayFixed(checkout, suspectOf(other)) === "PROCEED") closed.push(other.id);
  }
  return closed;
}

export async function prove(finding: Finding, baseDir: string, fixedDir: string, options: Options): Promise<Proof> {
  const { config, dir, seed } = options;
  const checkout: Checkout = { base: realpathSync(baseDir), fixed: realpathSync(fixedDir), dir: realpathSync(dir), config,
    adapters: adaptersPath(config.name), deadline: options.deadline };
  const counts: Counts = { ladder: 0, random: 0, edges: 0, compared: 0, controls: 0, confirmed: 0, ownTests: 0, otherFindings: 0 };
  const evidence: Evidence = { baseCommit: null, baseSha256: null, fixedSha256: null };
  const proof = (stop: Stop | undefined, closes: string[]): Proof =>
    ({ finding: finding.id, verdict: "PROCEED", ...stop, ...evidence, seed, counts, closes });
  try {
    const stop = await checks(checkout, finding, seed, counts, evidence);
    return proof(stop, stop ? [] : await alsoClosed(checkout, finding, counts));
  } catch (error) {
    return proof({ verdict: "UNKNOWN", failed: `check broke: ${error instanceof Error ? error.message : "unknown error"}` }, []);
  }
}

export function createProveStep(config: TargetConfig): CrewStep {
  return async (input, { dir, key, job, deadline }): Promise<StepResult> => {
    if (input.verdict !== "PROCEED") return input;
    const id = job.findingId;
    if (!id || !findingId.test(id)) return { verdict: "UNKNOWN", reason: "Invalid finding ID" };
    const finding = readJson<Finding>(join(dir, "findings", `${id}.json`));
    if (!finding || finding.private) return { verdict: "UNKNOWN", reason: "Missing finding" };
    // The seed follows from the job, so a resumed step repeats the same inputs.
    const seed = createHash("sha256").update(key).digest().readInt32BE();
    const proof = await prove(finding, env("BASE_REPO"), env("FIX_REPO"), { config, dir, seed, deadline: Math.min(deadline, Date.now() + budgetMs) });
    const name = `proof-${key}.json`;
    saveJson(dir, name, proof);
    const { verdict, failed, counterexample, counts, closes } = proof;
    if (verdict === "PROCEED") return { ...input, proof: name, seed, counts, closes };
    return { verdict, reason: failed ?? "unknown", proof: name,
      ...(verdict === "HALT" && { counterexample: counterexample ?? { check: failed ?? "unknown" } }) };
  };
}
