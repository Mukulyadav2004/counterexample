import * as fc from "fast-check";
import { textCounts, textProbes, type ChunkInput, type TextInput, type Adapter } from "./rules.ts";
import type { Argument, Stream } from "./proof-worker.ts";

export const randomRuns = 20_000;
const options = (seed: number) => ({ seed, numRuns: randomRuns });
const size = "xlarge" as const;
const edges = ["", " ", "0"] as const;
const unusual: Argument[] = [0, false, null, { special: "undefined" }, { special: "NaN" }, []];
export type Corpus<T> = { ladder: T[]; random: T[]; edges: T[] };
export type Probe = { piece: string; tail: string; marker?: RegExp };
export type TextCase = { input: Argument } | { probe: Probe; count: number };

export function textArgument(test: TextCase): Argument {
  return "input" in test ? test.input : test.probe.piece.repeat(test.count) + test.probe.tail;
}

export async function textCorpus(witness: TextInput, seed: number, limits: number[], unknown: boolean): Promise<Corpus<TextCase>> {
  const original = { piece: witness.piece, tail: witness.tail };
  const probes: Probe[] = [original, ...Array.from(textProbes(), ([piece, tail, marker]) => ({ piece, tail, marker }))];
  const ladder = [...new Set([1, 3, 7, ...textCounts(limits), witness.count])];
  const near = [1, 3, 7, ...limits.flatMap((n) => Array.from({ length: 9 }, (_, i) => Math.max(1, n + i - 4)))];
  const repeat = fc.record({ probe: fc.constantFrom(...probes), count: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...near) }, { weight: 1, arbitrary: fc.nat({ max: 2048 }) },
  ) });
  const raw = fc.string({ size, maxLength: 128 }).map((input) => ({ input }));
  return {
    ladder: probes.flatMap((probe) => ladder.map((count) => ({ probe, count }))),
    random: await fc.sample(fc.oneof({ weight: 4, arbitrary: repeat }, { weight: 1, arbitrary: raw }), options(seed)),
    edges: [...edges, ...(unknown ? unusual : [])].map((input) => ({ input })),
  };
}

function textStreams(label: string, template: string) {
  const text = fc.string({ size, maxLength: 48 });
  const offset = fc.integer({ min: 0, max: template.length });
  const edited = fc.tuple(offset, text).map(([i, part]) => template.slice(0, i) + part + template.slice(i + 1));
  return fc.oneof(text, edited).map((payload) => ({ label, payload }));
}

function byteStreams(label: string, template: Uint8Array) {
  const bytes = fc.uint8Array({ size, maxLength: 48 });
  const offset = fc.integer({ min: 0, max: template.length });
  const edited = fc.tuple(offset, bytes).map(([i, part]) => [...template.slice(0, i), ...part, ...template.slice(i + 1)]);
  return fc.oneof(bytes.map((part) => [...part]), edited).map((payload) => ({ label, payload }));
}

export async function streamCorpus(adapter: Adapter, witness: ChunkInput, seed: number): Promise<Corpus<Stream>> {
  const ladder = adapter.inputs.map(([label, input]) => ({ label, payload: typeof input === "string" ? input : [...input] }));
  const arbitraries = adapter.inputs.map(([label, input]) => typeof input === "string"
    ? textStreams(label, input) : byteStreams(label, input));
  if (!arbitraries.length) throw new Error("no stream fixtures");
  if (witness.payload !== undefined) ladder.push({ label: witness.label, payload: witness.payload });
  return {
    ladder, random: await fc.sample(fc.oneof(...arbitraries), options(seed)),
    edges: adapter.inputs.flatMap(([label, input]) => edges.map((text) => ({ label,
      payload: typeof input === "string" ? text : [...Buffer.from(text)],
    }))),
  };
}
