import * as fc from "fast-check";
import { textCounts, textProbes, type ChunkInput, type TextInput, type Adapter } from "./rules.ts";
import type { Argument, Stream } from "./proof-worker.ts";

export const randomRuns = 20_000;
const options = (seed: number) => ({ seed, numRuns: randomRuns });
const size = "xlarge" as const;
const maxEdited = 2_000; // a slow expression must not eat the night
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

const inserts = ["\n", "\r\n", "\t", " ", "  ", "0", "9", "-", "_", ".", ",", ":", ";", "/", "\\", "\"", "'", "`", "(", ")", "[", "]", "{", "}", "<", ">", "#", "*", "@", "é", "😀", "a", "Z",
  "\u00a0", "\ufeff", "\u2028", "\v", "\0"];
const runs = [3, 20, 130, 600]; // a "fix" that only bounds a repetition fails on the long ones

// Texts of the project's own tests, and random edits of them. They reach branches that random letters never reach.
export async function editedCorpus(texts: string[], seed: number, unknown: boolean): Promise<Corpus<TextCase>> {
  const long = [...texts].sort((a, b) => b.length - a.length).slice(0, 40);
  // The first texts are the ones a test hands to the function itself. The long ones have the most structure.
  const text = fc.oneof(fc.constantFrom(...texts.slice(0, 40)), fc.constantFrom(...long), fc.constantFrom(...texts));
  const place = fc.double({ min: 0, max: 1, noNaN: true });
  const part = fc.tuple(text, place, place).map(([from, a, b]) => from.slice(Math.floor(Math.min(a, b) * from.length), Math.ceil(Math.max(a, b) * from.length)));
  const run = fc.tuple(fc.constantFrom(...inserts), fc.constantFrom(...runs)).map(([piece, n]) => piece.repeat(n));
  const added = fc.oneof({ weight: 4, arbitrary: fc.constantFrom(...inserts) }, { weight: 3, arbitrary: part }, { weight: 1, arbitrary: run },
    { weight: 1, arbitrary: fc.string({ maxLength: 8 }) });
  const edit = fc.record({ at: place, remove: fc.oneof(fc.constant(0), fc.nat({ max: 12 }), fc.nat({ max: 400 })), added: fc.oneof(fc.constant(""), added) });
  const edited = fc.tuple(text, fc.array(edit, { minLength: 1, maxLength: 4 })).map(([from, edits]) => edits.reduce((now, { at, remove, added: extra }) => {
    const i = Math.floor(at * now.length);
    return now.slice(0, i) + extra + now.slice(i + remove);
  }, from).slice(0, maxEdited));
  const raw = fc.string({ size, maxLength: 128 });
  return {
    ladder: texts.map((input) => ({ input })),
    random: (await fc.sample(fc.oneof({ weight: 9, arbitrary: edited }, { weight: 1, arbitrary: raw }), options(seed))).map((input) => ({ input })),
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
