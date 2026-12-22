import { isDeepStrictEqual as equal } from "node:util";
import { startWorker, type EncodedValue, type Suspect, type WorkerResult } from "./run-worker.ts";
import { TIMING_WANT, type RuleInput, type StreamPayload } from "./rules.ts";
import type { TargetConfig } from "./config.ts";

export type Verdict = "PROCEED" | "HALT" | "UNKNOWN";
export type ReplayOptions = { repoDir: string; config: TargetConfig; adapters: string; timeoutMs: number };
type Worker = ReturnType<typeof startWorker>;
type Replay = (input: RuleInput) => Promise<WorkerResult>;
type Comparison = { pass: true } | { pass: false; got: EncodedValue } | undefined;

function replayWith(worker: Worker, { file, fn }: Suspect, { adapters, timeoutMs }: ReplayOptions): Replay {
  return (input) => worker.run({ rule: "replay", file, fn, input, adapters }, { timeoutMs });
}

function fresh(options: ReplayOptions, suspect: Suspect, input: RuleInput) {
  const worker = startWorker(options.repoDir, options.config);
  return replayWith(worker, suspect, options)(input).finally(() => worker.close());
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

async function confirm(options: ReplayOptions, suspect: Suspect): Promise<{ verdict: Verdict; stream?: StreamPayload }> {
  const control = controlInput(suspect.input);
  if (suspect.want === TIMING_WANT || equal(control, suspect.input)) return { verdict: "UNKNOWN" };
  const baseline = await fresh(options, suspect, control);
  if (!goodControl(baseline, suspect)) return { verdict: "UNKNOWN" };
  const runs = await Promise.all(Array.from({ length: 3 }, async () => comparison(await fresh(options, suspect, suspect.input), suspect)));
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
  return count === "each" ? suspect : undefined;
}

// Enumerate distinct deletions (including noncontiguous ones) by increasing length.
function* subsequences<T>(values: T[], size: number, start = 0, prefix: T[] = []): Generator<T[]> {
  if (size === 0) { yield prefix; return; }
  const seen = new Set<T>();
  for (let i = start; i <= values.length - size; i++) {
    if (seen.has(values[i])) continue;
    seen.add(values[i]);
    yield* subsequences(values, size - 1, i + 1, [...prefix, values[i]]);
  }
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

function* shorterInputs(input: RuleInput, payload: StreamPayload): Generator<RuleInput> {
  const chars: (string | number)[] = [...payload];
  const first = "cut" in input ? (input.cut === "each" ? 2 : Number(input.cut) + 1) : 0;
  for (let size = first; size < chars.length; size++) {
    for (const parts of subsequences(chars, size)) {
      const smaller = typeof payload === "string" ? parts.join("") : parts as number[];
      if ("piece" in input) yield { ...input, tail: smaller as string };
      else if (input.cut === "each" || input.cut < smaller.length) yield { ...input, payload: smaller };
    }
  }
}

async function smallestPayload(suspect: Suspect, replay: Replay, stream?: StreamPayload) {
  const payload = "tail" in suspect.input ? suspect.input.tail : stream;
  if (payload === undefined) throw new Error("stream unavailable during shrink");
  let best: Suspect | undefined;
  for (const input of shorterInputs(suspect.input, payload)) {
    best = await evaluatePayload(suspect, input, replay);
    if (best) break;
  }
  return best ?? await evaluatePayload(suspect, suspect.input, replay);
}

export async function verifyReplay(options: ReplayOptions, suspect: Suspect): Promise<{ verdict: Verdict; suspect?: Suspect }> {
  const initial = await confirm(options, suspect);
  if (initial.verdict !== "PROCEED") return { verdict: initial.verdict };
  const worker = startWorker(options.repoDir, options.config);
  const run = replayWith(worker, suspect, options);
  const deadline = performance.now() + options.timeoutMs;
  const replay: Replay = (input) => performance.now() < deadline ? run(input) : Promise.resolve({ status: "UNKNOWN", reason: "shrink budget exhausted" });
  try {
    const counted = await smallestCount(suspect, replay, initial.stream);
    const shrunk = counted && await smallestPayload(counted, replay, initial.stream);
    if (!shrunk) return { verdict: "UNKNOWN" };
    if (equal(shrunk, suspect) || (await confirm(options, shrunk)).verdict === "PROCEED") return { verdict: "PROCEED", suspect: shrunk };
    return { verdict: "UNKNOWN" };
  } catch {
    return { verdict: "UNKNOWN" };
  } finally {
    worker.close();
  }
}
