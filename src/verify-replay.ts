import { isDeepStrictEqual as equal } from "node:util";
import { startWorker, type EncodedValue, type Suspect, type WorkerResult } from "./run-worker.ts";
import { TIMING_WANT, type RuleInput, type StreamPayload } from "./rules.ts";
import type { TargetConfig } from "./config.ts";

export type Verdict = "PROCEED" | "HALT" | "UNKNOWN";
export type ReplayOptions = { repoDir: string; config: TargetConfig; adapters: string; timeoutMs: number;
  shrinkBudgetMs?: number; deadline?: number }; // deadline uses performance.now()
export const confirmationRuns = 3;
type Worker = ReturnType<typeof startWorker>;
type Replay = (input: RuleInput) => Promise<WorkerResult>;
type Comparison = { pass: true } | { pass: false; got: EncodedValue } | undefined;

function replayWith(worker: Worker, { file, fn }: Suspect, { adapters, timeoutMs }: ReplayOptions, deadline = Infinity): Replay {
  return (input) => {
    const remaining = Math.min(timeoutMs, Math.ceil(deadline - performance.now()));
    return remaining > 0 ? worker.run({ rule: "replay", file, fn, input, adapters }, { timeoutMs: remaining })
      : Promise.resolve({ status: "UNKNOWN", reason: "shrink budget exhausted" });
  };
}

function fresh(options: ReplayOptions, suspect: Suspect, input: RuleInput, deadline: number) {
  const worker = startWorker(options.repoDir, options.config);
  return replayWith(worker, suspect, options, deadline)(input).finally(() => worker.close());
}

export function controlInput(input: RuleInput): RuleInput {
  if (!("piece" in input)) return { ...input, cut: 0 };
  return input.count ? { ...input, count: Math.min(1, input.count - 1) } : { ...input, tail: "" };
}

function comparison(result: WorkerResult, suspect: Suspect): Comparison {
  if (result.status !== "PROCEED") return;
  if ("error" in result) {
    if (suspect.rule === "crash") return result.crash ? { pass: false, got: result.error } : undefined;
    return { pass: false, got: { type: "object", entries: [["error", result.error]] } };
  }
  if ("value" in result) return suspect.rule === "crash" || equal(result.value, suspect.want)
    ? { pass: true } : { pass: false, got: result.value };
}

function goodControl(result: WorkerResult, suspect: Suspect) {
  return result.status === "PROCEED" && "value" in result && comparison(result, suspect)?.pass === true;
}

async function confirm(options: ReplayOptions, suspect: Suspect, deadline = Infinity): Promise<{ verdict: Verdict; stream?: StreamPayload }> {
  const control = controlInput(suspect.input);
  if (suspect.want === TIMING_WANT || equal(control, suspect.input)) return { verdict: "UNKNOWN" };
  const baseline = await fresh(options, suspect, control, deadline);
  if (!goodControl(baseline, suspect)) return { verdict: "UNKNOWN" };
  const runs = await Promise.all(Array.from({ length: confirmationRuns }, async () =>
    comparison(await fresh(options, suspect, suspect.input, deadline), suspect)));
  if (runs.every((run) => run?.pass === true)) return { verdict: "HALT" };
  if (runs.every((run) => run?.pass === false && equal(run.got, suspect.got))) {
    return { verdict: "PROCEED", stream: "stream" in baseline ? baseline.stream : undefined };
  }
  return { verdict: "UNKNOWN" };
}

export function countOf(input: RuleInput) { return "count" in input ? input.count : input.cut; }

function atCount(input: RuleInput, count: number): RuleInput {
  return "count" in input ? { ...input, count } : { ...input, cut: count };
}

async function smallestCount(suspect: Suspect, replay: Replay, stream?: StreamPayload): Promise<Suspect | undefined> {
  const count = countOf(suspect.input);
  const first = "count" in suspect.input ? 0 : 1;
  const last = count === "each" ? (stream?.length ?? 0) - 1 : count;
  // Scan in order: bugs need not be monotone in the count.
  for (let n = first; n <= last; n++) {
    const input = atCount(suspect.input, n);
    if (equal(controlInput(input), input)) continue;
    const checked = comparison(await replay(input), suspect);
    if (!checked) return;
    if (!checked.pass) return { ...suspect, input, got: checked.got };
  }
}

function payloadParts(input: RuleInput, payload: StreamPayload) {
  // Stream cuts use UTF-16 offsets; text deletions keep whole Unicode code points.
  return typeof payload === "string" ? ("cut" in input ? payload.split("") : [...payload]) : payload;
}

function withPayload(input: RuleInput, parts: (string | number)[], text: boolean): RuleInput {
  if ("piece" in input) return { ...input, tail: parts.join("") };
  return { ...input, payload: text ? parts.join("") : parts as number[] };
}

async function evaluatePayload(suspect: Suspect, input: RuleInput, replay: Replay) {
  const control = controlInput(input);
  if (equal(control, input)) return;
  const baseline = await replay(control);
  if (baseline.status === "UNKNOWN") throw new Error("control unavailable during shrink");
  if (baseline.status !== "PROCEED" || !("value" in baseline)) return;
  const candidate = { ...suspect, input, want: suspect.rule === "crash" ? suspect.want : baseline.value };
  const n = countOf(input);
  if (typeof n === "number" && n > 0 && !equal(control, atCount(input, n - 1))) {
    const previous = comparison(await replay(atCount(input, n - 1)), candidate);
    if (!previous) throw new Error("neighbor unavailable during shrink");
    if (!previous.pass) return;
  }
  const checked = comparison(await replay(input), candidate);
  if (!checked) throw new Error("candidate unavailable during shrink");
  if (!checked.pass) return { ...candidate, got: checked.got };
}

async function smallestPayload(suspect: Suspect, replay: Replay, stream: StreamPayload | undefined,
  accept: (candidate: Suspect) => Promise<boolean>, deadline: number) {
  const payload = "tail" in suspect.input ? suspect.input.tail : stream;
  if (payload === undefined) return;
  let parts: (string | number)[] = payloadParts(suspect.input, payload);
  const count = countOf(suspect.input);
  const min = "cut" in suspect.input ? (count === "each" ? 2 : count + 1) : 0;
  for (let size = Math.ceil(parts.length / 2); size > 0; size = Math.floor(size / 2)) {
    let start = 0;
    while (start + size <= parts.length && parts.length - size >= min && performance.now() < deadline) {
      const shorter = [...parts.slice(0, start), ...parts.slice(start + size)];
      const input = withPayload(suspect.input, shorter, typeof payload === "string");
      const candidate = await evaluatePayload(suspect, input, replay);
      if (candidate && await accept(candidate)) { suspect = candidate; parts = shorter; start = 0; }
      else start += size;
    }
  }
}

type ReplayVerdict = { verdict: "PROCEED"; suspect: Suspect } | { verdict: "HALT" | "UNKNOWN" };

export async function verifyReplay(options: ReplayOptions, suspect: Suspect): Promise<ReplayVerdict> {
  const jobDeadline = options.deadline ?? Infinity;
  const initial = await confirm(options, suspect, jobDeadline);
  if (initial.verdict !== "PROCEED") return { verdict: initial.verdict };
  const deadline = Math.min(jobDeadline, performance.now() + (options.shrinkBudgetMs ?? options.timeoutMs));
  const worker = startWorker(options.repoDir, options.config);
  const replay = replayWith(worker, suspect, options, deadline);
  let best = suspect;
  const accept = async (candidate: Suspect) => {
    if (equal(candidate, best)) return true;
    if (performance.now() >= deadline || (await confirm(options, candidate, deadline)).verdict !== "PROCEED") return false;
    best = candidate;
    return true;
  };
  try {
    const counted = await smallestCount(suspect, replay, initial.stream);
    if (counted) await accept(counted);
    await smallestPayload(best, replay, initial.stream, accept, deadline);
  } catch {
    // Shrinking is optional; never discard a witness confirmed in fresh workers.
  } finally {
    worker.close();
  }
  return { verdict: "PROCEED", suspect: best };
}
