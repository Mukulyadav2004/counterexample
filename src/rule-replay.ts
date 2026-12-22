import { adapterList, Checks, copyPart, isRuleInput, textCall, TIMING_GOT, type ChunkInput, type StreamPayload, type Watch } from "./rules.ts";
import type { EncodedValue, WorkerJob } from "./run-worker.ts";

type Job = Extract<WorkerJob, { rule: "replay" }>;
type Module = Record<string, unknown>;

export function streamParts<T extends string | Uint8Array>(stream: T, cut: ChunkInput["cut"]) {
  if (cut === 0) return [stream];
  if (cut === "each") return Array.from({ length: stream.length }, (_, i) => stream.slice(i, i + 1));
  return [stream.slice(0, cut), stream.slice(cut)];
}

async function replayStream(job: Job, input: ChunkInput, module: Module, checks: Checks) {
  if (!job.adapters || input.adapter !== job.fn) throw new Error("invalid adapter job");
  const adapter = (await adapterList(job.adapters)).find(({ name, file }) => name === job.fn && file === job.file);
  const original = adapter?.inputs.find(([label]) => label === input.label)?.[1];
  if (!adapter || original === undefined) throw new Error("unknown adapter input");
  const { payload, cut } = input;
  if (payload !== undefined && typeof payload !== typeof original && !(Array.isArray(payload) && typeof original !== "string")) {
    throw new Error("invalid stream type");
  }
  const stream = Array.isArray(payload) ? (Buffer.isBuffer(original) ? Buffer.from(payload) : Uint8Array.from(payload)) : payload ?? original;
  if (typeof cut === "number" && cut !== 0 && cut >= stream.length) throw new Error("invalid cut");
  const text = typeof stream === "string" ? stream : Buffer.from(stream).toString("utf8");
  const outcome = await checks.call(input, text, () => adapter.run(module, streamParts(stream, cut).map(copyPart)));
  const data: StreamPayload = typeof stream === "string" ? stream : Array.from(stream);
  return { outcome, ...(cut === 0 ? { stream: data } : {}) };
}

async function replayText(job: Job, module: Module, checks: Checks) {
  const fn = module[job.fn];
  if (typeof fn !== "function" || !("piece" in job.input)) throw new Error("invalid text job");
  return { outcome: await textCall(checks, fn as (text: string) => unknown, job.input) };
}

export async function replayRule(job: Job, module: Module, watch: Watch, encode: (value: unknown) => EncodedValue) {
  if (!isRuleInput(job.input)) throw new Error("invalid replay input");
  const checks = new Checks(watch);
  const { outcome, ...extra } = "piece" in job.input ? await replayText(job, module, checks) : await replayStream(job, job.input, module, checks);
  if ("ignored" in outcome || checks.findings.get("crash")?.got === TIMING_GOT) {
    return { status: "UNKNOWN", reason: "call could not be checked" };
  }
  if ("error" in outcome) {
    return { status: "PROCEED", error: encode(outcome.error), ...(checks.findings.has("crash") ? { crash: true } : {}) };
  }
  return { status: "PROCEED", value: encode(outcome.value), ...extra };
}
