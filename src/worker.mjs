import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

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

async function run(line) {
  let job, fn;
  try {
    job = JSON.parse(line);
    if (typeof job?.file !== "string" || typeof job.fn !== "string") return unknown("invalid job");
    const module = await import(pathToFileURL(resolve(process.argv[2], job.file)).href);
    fn = Object.hasOwn(module, job.fn) ? module[job.fn] : undefined;
  } catch {
    return unknown(job === undefined ? "invalid job" : "module load failed");
  }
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
