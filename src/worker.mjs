import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { adapterList, chunks, chunksReply, crash, frontText, isLimits, isTextInput, isTextProbes, ruleReply } from "./rules.ts";
import { replayRule } from "./rule-replay.ts";
import { proofBatch } from "./proof-worker.ts";

const refuseNetwork = () => { throw new Error("network is off in the worker"); };
net.Socket.prototype.connect = refuseNetwork;
globalThis.fetch = refuseNetwork;
dns.lookup = refuseNetwork;
syncBuiltinESMExports();

// The OS can inject variables even when spawn supplies an explicit environment.
const allowedEnv = new Set(["PATH", "HOME", "CX_WORKSPACES"]);
for (const key of Object.keys(process.env)) if (!allowedEnv.has(key)) delete process.env[key];

// Reserve stdout for protocol responses, even if a module logs as it loads.
const send = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);

function encode(value) {
  if (value === undefined) return { type: "undefined" };
  if (typeof value === "bigint") return { type: "bigint", value: value.toString() };
  if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
    return { type: "number", value: Object.is(value, -0) ? "-0" : String(value) };
  }
  if (typeof value === "function" || typeof value === "symbol") throw new Error("unsupported value");
  if (value instanceof Error) {
    const { name, message, code } = value;
    return { type: "error", name, message, ...(typeof code === "string" ? { code } : {}) };
  }
  if (value instanceof Map) return { type: "map", entries: [...value].map(([k, v]) => [encode(k), encode(v)]) };
  if (value instanceof Set) return { type: "set", values: [...value].map(encode) };
  if (Array.isArray(value)) return Array.from(value, encode);
  if (value && typeof value === "object") {
    return { type: "object", entries: Object.entries(value).map(([k, v]) => [k, encode(v)]) };
  }
  return value;
}

const unknown = (reason) => ({ status: "UNKNOWN", reason });

const watch = (input) => new Promise((done, reject) => {
  send(`${JSON.stringify({ probe: input })}\n`, (error) => error ? reject(error) : done());
});

async function runRule(job, module) {
  if (job.rule === "proof") return proofBatch(job, module);
  if (job.rule === "replay") return replayRule(job, module, watch, encode);
  if (job.rule === "chunks" && typeof job.adapters === "string") {
    const adapters = await adapterList(job.adapters);
    const adapter = adapters.find(({ name, file }) => name === job.fn && file === job.file);
    if (!adapter) return unknown("adapter not found");
    return chunksReply(await chunks(adapter, module, watch), adapter, encode);
  }
  const fn = module[job.fn];
  if (typeof fn !== "function") return unknown("export is not a function");
  if (job.rule === "front-text" && isLimits(job.limits) && (job.probes === undefined || isTextProbes(job.probes))) {
    return ruleReply(await frontText(fn, job.limits, watch, job.probes), job, encode);
  }
  if (job.rule === "crash" && isTextInput(job.input)) return ruleReply(await crash(fn, job.input, watch), job, encode);
  return unknown("invalid rule job");
}

async function run(line) {
  let job, module;
  try {
    job = JSON.parse(line);
    if (typeof job?.file !== "string" || typeof job.fn !== "string") return unknown("invalid job");
    module = await import(pathToFileURL(resolve(process.argv[2], job.file)).href);
  } catch {
    return unknown(job === undefined ? "invalid job" : "module load failed");
  }
  if (job.rule !== undefined) {
    try { return await runRule(job, module); }
    catch { return unknown("rule check failed"); }
  }
  const fn = module[job.fn];
  if (typeof fn !== "function") return unknown("export is not a function");
  let value, threw = false;
  try {
    value = fn(job.input);
  } catch (error) {
    threw = true;
    value = error;
  }
  try {
    if (!threw && typeof value?.then === "function") {
      void Promise.resolve(value).catch(() => {});
      return unknown("function returned a promise");
    }
    return { status: "PROCEED", [threw ? "error" : "value"]: encode(value) };
  } catch {
    return unknown("could not encode result");
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  send(`${JSON.stringify(await run(line))}\n`);
}
