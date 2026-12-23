import { isDeepStrictEqual, types } from "node:util";

export type TextInput = { piece: string; count: number; tail: string };
export type StreamPayload = string | number[];
export type ChunkInput = { adapter: string; label: string; cut: number | "each"; payload?: StreamPayload };
export type RuleInput = TextInput | ChunkInput;
export type Rule = "front-text" | "chunks" | "crash";
export type Finding = { rule: Rule; input: RuleInput; want: unknown; got: unknown };
type Part = string | Uint8Array;
export type Adapter = {
  name: string;
  file: string;
  inputs: [string, Part][];
  run(module: Record<string, unknown>, parts: Part[]): unknown;
};
export type Watch = (input: RuleInput | null) => void | Promise<void>;
export const CALL_LIMIT_MS = 1000;
export const TIMING_WANT = `call completes within ${CALL_LIMIT_MS} ms`;
export const TIMING_GOT = `call exceeded ${CALL_LIMIT_MS} ms`;

const ladder = [8, 15, 16, 31, 32, 63, 64, 65, 127, 128, 129, 255, 256, 257, 1023, 1024, 1025];
const noise = ["[1] ", "a b\n", "{x} ", "( ", '"q" ', "# h\n"];
const payloads: [string, RegExp][] = [
  ['{"verdict":"ok"}', /\bverdict["']?\s*:\s*["']ok["']/],
  ["answer: 42", /\b42\b/],
  ['```json\n{"a":1}\n```', /["']a["']\s*:\s*1\b/],
  ["<b>x</b>", /\bx\b/],
  ["2024-01-02", /\b2024\b/],
  ["https://a.b/c", /\ba\.b(?:\/c)?\b/],
];

export function carries(value: unknown, data: RegExp, seen = new Set<object>()): boolean {
  if (typeof value === "string") {
    if (/^(?:(?:(?:type|range|syntax)?error|invalid|failed|unexpected|could not|cannot|unable to)\b|file:\/\/|\.{0,2}\/|[a-z]:\\)/i.test(value.trim())) return false;
    return data.test(value);
  }
  if (typeof value === "number") return data.test(String(value));
  if (!value || typeof value !== "object" || types.isNativeError(value) || seen.has(value)) return false;
  seen.add(value);
  if (value instanceof Date) return !Number.isNaN(value.getTime()) && data.test(value.toISOString());
  if (value instanceof URL) return data.test(value.href);
  if (value instanceof Map) return carries([...value], data, seen);
  if (value instanceof Set) return carries([...value], data, seen);
  const entries = Object.entries(value);
  const failed = entries.some(([key, entry]) => (key === "ok" || key === "success") && entry === false);
  for (const [key, entry] of entries) {
    if (/^(?:errors?|stack|path|filename)$/i.test(key) || (failed && key === "message")) continue;
    if (key === "verdict" && entry === "ok" && data.test('{"verdict":"ok"}')) return true;
    if (key === "a" && entry === 1 && data.test('{"a":1}')) return true;
    if (carries(entry, data, seen)) return true;
  }
  return false;
}

function deeplyNested(text: string): boolean {
  const stack: string[] = [];
  const close: Record<string, string> = { "}": "{", "]": "[", ")": "(" };
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if ("{[(".includes(c)) stack.push(c);
    if (stack.length > 1000) return true;
    if (stack.at(-1) === close[c] && stack.length) stack.pop();
  }
  return false;
}

// Messages that the JavaScript engine writes. A project that throws its own TypeError rejects the input on purpose.
const engineMessage = new RegExp(["^Cannot (?:read|set|convert|destructure|mix|assign|redefine|define|create|delete|add|use|access|perform|freeze|spread)\\b",
  "\\bis not (?:a function|a constructor|(?:async )?iterable|defined|an object|a symbol|extensible)\\b", "\\bcalled on (?:null|undefined|non-object|incompatible)\\b",
  "^Invalid (?:array length|string length|count value|code point|time value|typed array length|regular expression)\\b", "^Maximum call stack size exceeded$",
  "^Reduce of empty array\\b", "^Converting circular structure\\b", "^Do not know how to serialize\\b", "^Spread syntax\\b", "^Class constructor\\b",
  "^Object prototype may only\\b", "^Assignment to constant\\b", "^to(?:Fixed|Precision|Exponential|String)\\(\\)", "^Offset is outside\\b"].join("|"));

type Outcome = { value: unknown } | { error: unknown } | { ignored: true };

export class Checks {
  findings = new Map<Rule, Finding>();
  watch: Watch;

  constructor(watch: Watch) { this.watch = watch; }

  note(rule: Rule, input: RuleInput, want: unknown, got: unknown) {
    if (!this.findings.has(rule)) this.findings.set(rule, { rule, input, want, got });
  }

  async call(input: RuleInput, text: string, invoke: () => unknown): Promise<Outcome> {
    await this.watch(input);
    const start = performance.now();
    try {
      return { value: await invoke() };
    } catch (error) {
      if (types.isNativeError(error) && (error instanceof TypeError || error instanceof RangeError)) {
        if (error instanceof RangeError && /maximum call stack size exceeded/i.test(error.message) && deeplyNested(text)) {
          return { ignored: true };
        }
        if (engineMessage.test(error.message)) this.note("crash", input, "no TypeError or RangeError", error);
      }
      return { error };
    } finally {
      if (performance.now() - start > CALL_LIMIT_MS) this.note("crash", input, TIMING_WANT, TIMING_GOT);
      await this.watch(null);
    }
  }

  compare(rule: "front-text" | "chunks", input: RuleInput, want: unknown, got: Outcome) {
    if ("ignored" in got) return;
    if ("error" in got) this.note(rule, input, want, got);
    else if (!isDeepStrictEqual(want, got.value)) this.note(rule, input, want, got.value);
  }
}

export type RuleRun = { findings: Finding[]; checked: number };

export type TextProbe = { piece: string; tail: string; marker: number };

export function isTextProbes(probes: unknown): probes is TextProbe[] {
  return Array.isArray(probes) && probes.every((probe) => probe && typeof probe.piece === "string" &&
    typeof probe.tail === "string" && Number.isSafeInteger(probe.marker) && probe.marker >= 0);
}

export function* textProbes(): Generator<[string, string, RegExp]> {
  for (const [tail, data] of payloads) for (const piece of noise) yield [piece, tail, data];
}

export function textCounts(limits: number[]) {
  return [...new Set([...ladder, ...limits.flatMap((n) => [n - 1, n, n + 1])])]
    .filter((n) => Number.isSafeInteger(n) && n >= 0).sort((a, b) => a - b);
}

export async function frontText(fn: (text: string) => unknown, limits: number[], watch: Watch,
  probes?: TextProbe[]): Promise<RuleRun> {
  const checks = new Checks(watch);
  const counts = textCounts(limits);
  let checked = 0;
  const cases = probes?.map(({ piece, tail, marker }): [string, string, RegExp] =>
    [piece, tail, new RegExp(`\\b${marker}\\b`)]) ?? textProbes();
  for (const [piece, tail, data] of cases) {
    const at = (count: number) => textCall(checks, fn, { piece, count, tail });
    const [one, three, seven] = [await at(1), await at(3), await at(7)];
    if (!("value" in one && "value" in three && "value" in seven)) continue;
    if (!carries(one.value, data) || !isDeepStrictEqual(one.value, three.value) || !isDeepStrictEqual(one.value, seven.value)) continue;
    checked++;
    for (const count of counts) checks.compare("front-text", { piece, count, tail }, one.value, await at(count));
  }
  return { findings: [...checks.findings.values()], checked };
}

export function textCall(checks: Checks, fn: (text: string) => unknown, input: TextInput) {
  const text = input.piece.repeat(input.count) + input.tail;
  return checks.call(input, text, () => fn(text));
}

export async function crash(fn: (text: string) => unknown, input: TextInput, watch: Watch): Promise<RuleRun> {
  const checks = new Checks(watch);
  await textCall(checks, fn, input);
  return { findings: [...checks.findings.values()], checked: 1 };
}

function* cuts(input: Part): Generator<[ChunkInput["cut"], Part[]]> {
  for (let i = 1; i < input.length; i++) yield [i, [input.slice(0, i), input.slice(i)]];
  yield ["each", Array.from({ length: input.length }, (_, i) => input.slice(i, i + 1))];
}

export function copyPart(part: Part): Part {
  if (typeof part === "string") return part;
  return Buffer.isBuffer(part) ? Buffer.from(part) : part.slice();
}

export async function chunks(adapter: Adapter, module: Record<string, unknown>, watch: Watch): Promise<RuleRun> {
  const checks = new Checks(watch);
  let checked = 0;
  for (const [label, stream] of adapter.inputs) {
    const text = typeof stream === "string" ? stream : Buffer.from(stream).toString("utf8");
    const at = (cut: ChunkInput["cut"], parts: Part[]) => checks.call(
      { adapter: adapter.name, label, cut }, text,
      () => adapter.run(module, parts.map(copyPart)),
    );
    const whole = await at(0, [stream]);
    if (!("value" in whole)) continue;
    checked++;
    for (const [cut, parts] of cuts(stream)) {
      checks.compare("chunks", { adapter: adapter.name, label, cut }, whole.value, await at(cut, parts));
    }
  }
  return { findings: [...checks.findings.values()], checked };
}

export function readAdapters(value: unknown): Adapter[] {
  if (!Array.isArray(value) || !value.every((entry) => entry && typeof entry.name === "string"
    && typeof entry.file === "string" && typeof entry.run === "function" && Array.isArray(entry.inputs)
    && entry.inputs.every((pair: unknown) => Array.isArray(pair) && pair.length === 2
      && typeof pair[0] === "string" && (typeof pair[1] === "string" || pair[1] instanceof Uint8Array)))) {
    throw new Error("invalid adapters");
  }
  return value;
}

export function isRuleInput(input: unknown): input is RuleInput {
  if (!input || typeof input !== "object") return false;
  if ("piece" in input) return typeof input.piece === "string" && "tail" in input && typeof input.tail === "string"
    && "count" in input && typeof input.count === "number" && Number.isSafeInteger(input.count) && input.count >= 0;
  return "adapter" in input && typeof input.adapter === "string" && "label" in input && typeof input.label === "string"
    && "cut" in input && (input.cut === "each" || (typeof input.cut === "number" && Number.isSafeInteger(input.cut) && input.cut >= 0))
    && (!("payload" in input) || typeof input.payload === "string" || (Array.isArray(input.payload)
      && input.payload.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)));
}

export function isTextInput(input: unknown): input is TextInput {
  return isRuleInput(input) && "piece" in input;
}

export function ruleReply(run: RuleRun, job: { fn: string; file: string }, encode: (value: unknown) => unknown) {
  const suspects = run.findings.map(({ want, got, ...finding }) => ({
    ...finding, fn: job.fn, file: job.file, want: encode(want), got: encode(got),
  }));
  if (suspects.length) return { status: "HALT", suspects };
  return { status: "PROCEED", suspects, checked: run.checked };
}

export function chunksReply(run: RuleRun, adapter: Adapter, encode: (value: unknown) => unknown) {
  if (!run.findings.length && (run.checked < adapter.inputs.length || !run.checked)) {
    return { status: "UNKNOWN", reason: "could not observe whole stream events for every input" };
  }
  return ruleReply(run, { fn: adapter.name, file: adapter.file }, encode);
}

export function timeoutFinding(job: { fn: string; file: string }, input: RuleInput) {
  return { rule: "crash" as const, fn: job.fn, file: job.file, input, want: TIMING_WANT, got: TIMING_GOT };
}

export function isSuspect(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return "rule" in value && (value.rule === "front-text" || value.rule === "chunks" || value.rule === "crash")
    && "fn" in value && typeof value.fn === "string" && "file" in value && typeof value.file === "string"
    && "input" in value && isRuleInput(value.input) && "want" in value && "got" in value;
}

export function isLimits(limits: unknown): limits is number[] {
  return Array.isArray(limits) && limits.every((limit) => Number.isSafeInteger(limit) && limit >= 0 && limit <= 20_000);
}

export async function adapterList(path: string): Promise<Adapter[]> {
  const { pathToFileURL } = await import("node:url");
  return readAdapters((await import(pathToFileURL(path).href)).ADAPTERS);
}
