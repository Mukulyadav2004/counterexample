import { isDeepStrictEqual as equal } from "node:util";
import { deserialize, serialize } from "node:v8";
import { adapterList, CALL_LIMIT_MS, Checks, copyPart, TIMING_GOT, type StreamPayload } from "./rules.ts";
import { streamParts } from "./rule-replay.ts";

export type Argument = string | number | boolean | null | [] | { special: "undefined" | "NaN" };
export type Stream = { label: string; payload: StreamPayload };
/** With skipSlow a call over the time limit becomes a row of its own. Without it the whole batch has no result. */
export type ProofJob = { file: string; fn: string; rule: "proof"; skipSlow?: true } &
  ({ args: Argument[] } | { streams: Stream[]; adapters: string });
export type Observation = ({ value: unknown } | { error: unknown; crash: boolean } | { ignored: true }) & { mutated: boolean };
type Module = Record<string, unknown>;

export function argument(input: Argument) {
  if (input && typeof input === "object" && "special" in input) return input.special === "NaN" ? Number.NaN : undefined;
  return input;
}

export function streamCuts(length: number): (number | "each")[] {
  return [0, ...Array.from({ length: length - (length > 0 ? 1 : 0) }, (_, i) => i + 1), "each"];
}

async function observe(input: unknown, text: string, invoke: () => unknown, skipSlow = false): Promise<Observation> {
  const snapshot = deserialize(serialize(input));
  const checks = new Checks(() => {});
  const start = performance.now();
  const outcome = await checks.call({ piece: "", count: 0, tail: "" }, text, invoke);
  if (performance.now() - start > CALL_LIMIT_MS || checks.findings.get("crash")?.got === TIMING_GOT) {
    if (skipSlow) return { ignored: true, mutated: false };
    throw new Error("call timed out");
  }
  const mutated = !equal(snapshot, input);
  const row = "error" in outcome ? { error: outcome.error, crash: checks.findings.has("crash"), mutated }
    : { ...outcome, mutated };
  const copy = deserialize(serialize(row));
  if (!equal(row, copy)) throw new Error("unsupported result");
  return copy;
}

async function callStreams(job: Extract<ProofJob, { streams: Stream[] }>, module: Module) {
  const adapter = (await adapterList(job.adapters)).find(({ file, name }) => file === job.file && name === job.fn);
  if (!adapter) throw new Error("adapter not found");
  const rows: Observation[] = [];
  for (const { label, payload } of job.streams) {
    const fixture = adapter.inputs.find(([name]) => name === label)?.[1];
    if (fixture === undefined || (typeof fixture === "string") !== (typeof payload === "string")) throw new Error("unknown stream type");
    const stream = typeof payload === "string" ? payload : Buffer.isBuffer(fixture) ? Buffer.from(payload) : Uint8Array.from(payload);
    const text = typeof stream === "string" ? stream : Buffer.from(stream).toString("utf8");
    for (const cut of streamCuts(stream.length)) {
      const parts = streamParts(stream, cut).map(copyPart);
      rows.push(await observe(parts, text, () => adapter.run(module, parts)));
    }
  }
  return rows;
}

async function callArguments(job: Extract<ProofJob, { args: Argument[] }>, module: Module) {
  const fn = module[job.fn];
  if (typeof fn !== "function") throw new Error("not a function");
  const rows: Observation[] = [];
  for (const raw of job.args) {
    const input = argument(raw);
    rows.push(await observe(input, typeof input === "string" ? input : "", () => fn(input), job.skipSlow));
  }
  return rows;
}

export async function proofBatch(job: ProofJob, module: Module) {
  const rows = "args" in job ? await callArguments(job, module) : await callStreams(job, module);
  const bytes = serialize(rows);
  // Fail closed for values the transport cannot preserve (for example class instances with custom prototypes).
  if (!equal(rows, deserialize(bytes))) throw new Error("unsupported result");
  return { status: "PROCEED", observations: bytes.toString("base64") };
}

export function observations(bytes: string, length: number): Observation[] {
  const rows = deserialize(Buffer.from(bytes, "base64"));
  if (!Array.isArray(rows) || rows.length !== length || !rows.every((row) => row && typeof row.mutated === "boolean" &&
      (Object.hasOwn(row, "value") || (Object.hasOwn(row, "error") && typeof row.crash === "boolean") || row.ignored === true))) {
    throw new Error("invalid observations");
  }
  return rows;
}
