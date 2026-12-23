import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { startWorker } from "../src/run-worker.ts";

const repo = fileURLToPath(new URL("./fixtures/loader/", import.meta.url));
const file = "packages/caller/src/functions.ts";

function fixture(t: TestContext) {
  const worker = startWorker(repo, { workspaces: ["packages/*"] });
  t.after(() => worker.close());
  return (fn: string, input?: unknown, timeoutMs = 5000) => worker.run({ file, fn, input }, { timeoutMs });
}

test("loads workspace and relative TypeScript imports, erases type-only names and reuses the child", async (t) => {
  const run = fixture(t);
  assert.deepEqual(await run("clean", "hello"), { status: "PROCEED", value: "workspace-runtime-hello!" });
  assert.deepEqual(await Promise.all([run("counted"), run("counted")]), [
    { status: "PROCEED", value: 1 }, { status: "PROCEED", value: 2 },
  ]);
});

test("denies writes and network calls before target code loads and passes only the allowed environment", async (t) => {
  const run = fixture(t);
  const result = await run("write", "denied");
  assert.ok(result.status === "PROCEED" && "error" in result);
  assert.ok(result.error && typeof result.error === "object" && "type" in result.error && result.error.type === "error");
  assert.equal(result.error.code, "ERR_ACCESS_DENIED");
  assert.deepEqual(await run("network"), {
    status: "PROCEED", value: Array(3).fill("network is off in the worker"),
  });
  assert.deepEqual(await run("environment"), {
    status: "PROCEED", value: ["CX_WORKSPACES", "HOME", ...(process.env.PATH === undefined ? [] : ["PATH"])],
  });
});

test("keeps exceptions distinct from returned errors and encodes non-JSON values recursively", async (t) => {
  const run = fixture(t);
  assert.deepEqual(await run("throws", "bad input"), {
    status: "PROCEED", error: { type: "error", name: "TypeError", message: "bad input" },
  });
  assert.deepEqual(await run("special"), { status: "PROCEED", value: [
    { type: "undefined" }, { type: "number", value: "NaN" }, { type: "error", name: "TypeError", message: "returned" },
    { type: "map", entries: [[{ type: "bigint", value: "1" }, { type: "undefined" }]] },
    { type: "set", values: [{ type: "bigint", value: "2" }] }, { type: "bigint", value: "3" },
    { type: "object", entries: [["type", "undefined"]] },
  ] });
});

test("kills a job that loops and runs the queued job in a fresh child", { timeout: 40_000 }, async (t) => {
  const run = fixture(t);
  assert.deepEqual(await run("counted"), { status: "PROCEED", value: 1 });
  const started = performance.now();
  const hanging = run("loop", "", 100);
  const next = run("counted");
  assert.deepEqual(await hanging, { status: "UNKNOWN", reason: "timeout" });
  assert.ok(performance.now() - started < 1000);
  assert.deepEqual(await next, { status: "PROCEED", value: 1 });
});

test("reports missing modules and exports as UNKNOWN and keeps processing jobs", async (t) => {
  const worker = startWorker(repo, { workspaces: ["packages/*"] });
  t.after(() => worker.close());
  const options = { timeoutMs: 5000 };
  assert.deepEqual(await worker.run({ file: "missing.ts", fn: "clean" }, options), {
    status: "UNKNOWN", reason: "module load failed",
  });
  assert.deepEqual(await worker.run({ file, fn: "missing" }, options), {
    status: "UNKNOWN", reason: "export is not a function",
  });
  assert.deepEqual(await worker.run({ file, fn: "counted" }, options), { status: "PROCEED", value: 1 });
});
