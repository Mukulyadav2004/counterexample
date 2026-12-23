import type { JsonValue } from "@future-agi/omega-core";
import { isDeepStrictEqual as equal } from "node:util";
import { serialize } from "node:v8";
import type { TargetConfig } from "./config.ts";
import { targetsIn } from "./manifest.ts";
import { editedCorpus, streamCorpus, textArgument, textCorpus, type Corpus, type Probe, type TextCase } from "./proof-corpus.ts";
import { argument, observations, streamCuts, type Observation, type ProofJob, type Stream } from "./proof-worker.ts";
import { adapterList, carries, TIMING_GOT, type RuleInput } from "./rules.ts";
import { startWorker } from "./run-worker.ts";
import { join } from "node:path";

export type Counterexample = { input: JsonValue; old: JsonValue; new: JsonValue; expected: JsonValue };
export type Counts = { ladder: number; random: number; edges: number; compared: number; controls: number;
  confirmed: number; ownTests: number; otherFindings: number; tooSlow?: number };
const loadLimitMs = 120_000;
type Site = { file: string; fn: string };
type Options = { base: string; fixed: string; config: TargetConfig; site: Site; input: RuleInput;
  adapters: string; seed: number; deadline: number; counts: Counts; rule: string; texts?: string[] };
type Worker = ReturnType<typeof startWorker>;
type Expected = { value: unknown } | { noCrash: true };

function display(value: unknown): JsonValue {
  if (value === undefined) return { type: "undefined" };
  if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
    return { type: "number", value: Object.is(value, -0) ? "-0" : String(value) };
  }
  if (value instanceof Error) return { type: "error", name: value.name, message: value.message };
  try {
    const json = JSON.parse(JSON.stringify(value));
    if (equal(json, value)) return json;
  } catch { /* use lossless transport below */ }
  return { type: "v8", value: serialize(value).toString("base64") };
}

function result(row: Observation) {
  if ("ignored" in row) throw new Error("unavailable outcome");
  return "value" in row ? { value: row.value } : { error: row.error };
}

function compare(before: Observation, after: Observation, oracle?: Expected) {
  const old = result(before), next = result(after);
  const expected = oracle && "value" in oracle ? oracle : oracle && "error" in before && before.crash ? oracle : old;
  if (!after.mutated && ("noCrash" in expected ? "value" in next : equal(expected, next))) return;
  const show = (row: ReturnType<typeof result>) => "value" in row ? display(row.value) : { thrown: display(row.error) };
  return { old: show(old), new: after.mutated ? { result: show(next), mutated: true } : show(next),
    expected: "noCrash" in expected ? "no TypeError or RangeError" : show(expected) };
}

async function read(worker: Worker, job: ProofJob, length: number, deadline: number) {
  const timeoutMs = Math.min(20_000, deadline - Date.now());
  if (timeoutMs <= 0) throw new Error("proof deadline");
  const reply = await worker.run(job, { timeoutMs });
  if (reply.status !== "PROCEED" || !("observations" in reply)) throw new Error("unavailable comparison batch");
  return observations(reply.observations, length);
}

function* batches<T>(corpus: Corpus<T>, size: number) {
  for (const category of ["edges", "ladder", "random"] as const) {
    const cases = corpus[category];
    for (let i = 0; i < cases.length; i += size) yield { category, cases: cases.slice(i, i + size) };
  }
}

function stableControl(probe: Probe, rows: Observation[]) {
  const [one, three, seven] = rows;
  if (rows.some((row) => row.mutated) || !("value" in one && "value" in three && "value" in seven)) return;
  if (equal(one.value, three.value) && equal(one.value, seven.value) && (!probe.marker || carries(one.value, probe.marker))) {
    return { value: one.value };
  }
}

async function controls(options: Options, base: Worker, corpus: Corpus<TextCase>) {
  const probes = [...new Set(corpus.ladder.flatMap((test) => "probe" in test ? [test.probe] : []))];
  const args = probes.flatMap((probe) => [1, 3, 7].map((count) => textArgument({ probe, count })));
  const rows = await read(base, { ...options.site, rule: "proof", args }, args.length, options.deadline);
  options.counts.controls += args.length;
  return new Map(probes.map((probe, i) => [probe, stableControl(probe, rows.slice(i * 3, i * 3 + 3))]));
}

type Pair = (job: ProofJob, length: number) => Promise<Observation[][]>;
type Note = (length: number, input: JsonValue, mismatch: ReturnType<typeof compare>) => void;

async function compareText(options: Options, base: Worker, pair: Pair, note: Note, input?: Extract<RuleInput, { piece: string }>) {
  const { site, counts, rule, texts = [] } = options;
  const [old, fixed] = [options.base, options.fixed].map((dir) => targetsIn(join(dir, site.file)).find(({ fn }) => fn === site.fn));
  const anything = old?.param === "unknown";
  if (!input && !texts.length) throw new Error("no texts to compare with");
  const corpus = input ? await textCorpus(input, options.seed, [...(old?.limits ?? []), ...(fixed?.limits ?? [])], anything)
    : await editedCorpus(texts, options.seed, anything);
  const wants = rule === "front-text" ? await controls(options, base, corpus) : new Map<Probe, Expected>();
  for (const { category, cases } of batches(corpus, 128)) {
    const args = cases.map(textArgument);
    const [before, after] = await pair({ ...site, rule: "proof", args, ...(options.texts && { skipSlow: true as const }) }, cases.length);
    counts[category] += cases.length;
    cases.forEach((test, i) => {
      const arg = argument(args[i]);
      if ("ignored" in before[i]) { counts.tooSlow = (counts.tooSlow ?? 0) + 1; return; } // the old function was too slow to have an answer
      counts.compared++;
      if ("ignored" in after[i]) {
        note(typeof arg === "string" ? arg.length : 0, display(arg), { old: "an answer in time", new: TIMING_GOT, expected: "an answer in time" });
        return;
      }
      const oracle = "probe" in test && test.count > 0 ? wants.get(test.probe) : undefined;
      const want = oracle ?? (rule === "crash" && typeof arg === "string" ? { noCrash: true } as const : undefined);
      note(typeof arg === "string" || Array.isArray(arg) ? arg.length : 0, display(arg), compare(before[i], after[i], want));
    });
  }
}

function compareStream(stream: Stream, before: Observation[], after: Observation[], counts: Counts, note: Note, rule: string) {
  const cuts = streamCuts(stream.payload.length);
  const want = "value" in before[0] ? { value: before[0].value } : undefined;
  counts.compared += cuts.length;
  cuts.forEach((cut, i) => note(stream.payload.length, { ...stream, cut },
    compare(before[i], after[i], want ?? (rule === "crash" ? { noCrash: true } : undefined))));
}

async function compareStreams(options: Options, pair: Pair, note: Note, input: Extract<RuleInput, { cut: unknown }>) {
  const { site, adapters, counts } = options;
  const adapter = (await adapterList(adapters)).find(({ file, name }) => file === site.file && name === site.fn);
  if (!adapter) throw new Error("missing adapter");
  for (const { category, cases } of batches(await streamCorpus(adapter, input, options.seed), 32)) {
    const lengths = cases.map(({ payload }) => streamCuts(payload.length).length);
    const [before, after] = await pair({ ...site, rule: "proof", adapters, streams: cases }, lengths.reduce((a, b) => a + b, 0));
    counts[category] += cases.length;
    let offset = 0;
    cases.forEach((stream, i) => {
      const end = offset + lengths[i];
      compareStream(stream, before.slice(offset, end), after.slice(offset, end), counts, note, options.rule);
      offset = end;
    });
  }
}

export async function compareCheckouts(options: Options) {
  const { base, fixed, config, deadline, input } = options;
  const workers = [startWorker(base, config), startWorker(fixed, config)];
  let best: Counterexample | undefined;
  let shortest = Infinity;
  const note: Note = (length, input, mismatch) => {
    if (mismatch && length < shortest) { shortest = length; best = { input, ...mismatch }; }
  };
  const pair: Pair = (job, length) => Promise.all(workers.map((worker) => read(worker, job, length, deadline)));
  try {
    // Loading a module can take longer than a batch may.
    const first: ProofJob = { ...options.site, rule: "proof", args: [] };
    if (options.texts) await Promise.all(workers.map((worker) => worker.run(first, { timeoutMs: Math.min(loadLimitMs, Math.max(1, deadline - Date.now())) })));
    if (options.texts) await compareText(options, workers[0], pair, note);
    else if ("piece" in input) await compareText(options, workers[0], pair, note, input);
    else await compareStreams(options, pair, note, input);
    return best;
  } finally { workers.forEach((worker) => worker.close()); }
}
