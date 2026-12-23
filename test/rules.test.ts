import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { frontText } from "../src/rules.ts";
import { startWorker, type WorkerJob } from "../src/run-worker.ts";

const repo = fileURLToPath(new URL("./fixtures/rules/", import.meta.url));
const adapters = fileURLToPath(new URL("./fixtures/rules/adapters.mjs", import.meta.url));
const file = "functions.ts";

function fixture(t: TestContext) {
  const worker = startWorker(repo, { workspaces: [] });
  t.after(() => worker.close());
  return (job: WorkerJob) => worker.run(job, { timeoutMs: 5000 });
}

test("front-text detects changed data with the same shape and skips non-carrying or unstable values", async (t) => {
  const run = fixture(t);
  const check = (fn: string) => run({ rule: "front-text", file, fn, limits: [40] });
  const bad = await check("wrongValue");
  assert.equal(bad.status, "HALT");
  const [suspect] = bad.suspects;
  assert.deepEqual({ ...suspect, want: undefined, got: undefined }, {
    rule: "front-text", fn: "wrongValue", file, input: { piece: "[1] ", count: 39, tail: "answer: 42" },
    want: undefined, got: undefined,
  });
  assert.notDeepEqual(suspect.got, suspect.want);
  assert.deepEqual(await check("cleanValue"), { status: "PROCEED", suspects: [], checked: 6 });
  for (const fn of ["pathOrError", "unstable"]) {
    assert.deepEqual(await check(fn), { status: "PROCEED", suspects: [], checked: 0 });
  }
});

test("front-text probes the entire ladder and both sides of every limit, even after a mismatch", async () => {
  const seen: number[] = [];
  await frontText((text) => {
    if (!text.startsWith("[1] ") || !text.endsWith("answer: 42")) return;
    const count = (text.length - "answer: 42".length) / 4;
    seen.push(count);
    return count === 8 ? { n: 42, changed: true } : { n: 42, changed: false };
  }, [4, 40], () => {});
  assert.deepEqual(seen, [1, 3, 7, 3, 4, 5, 8, 15, 16, 31, 32, 39, 40, 41, 63, 64, 65, 127, 128, 129, 255, 256, 257, 1023, 1024, 1025]);
});

test("chunks detects a bytewise-only difference and keeps all events from the clean adapter", async (t) => {
  const run = fixture(t);
  const check = (fn: string) => run({ rule: "chunks", file, fn, adapters });
  assert.deepEqual(await check("brokenBytes"), {
    status: "HALT", suspects: [{
      rule: "chunks", fn: "brokenBytes", file, input: { adapter: "brokenBytes", label: "encoded", cut: "each" },
      want: [195, 169, 240, 159, 152, 128], got: [195, 169, 240, 159, 152],
    }],
  });
  assert.deepEqual(await check("cleanBytes"), { status: "PROCEED", suspects: [], checked: 1 });
});

test("crash distinguishes native exceptions, returned errors, fake names and deep stack overflow", async (t) => {
  const run = fixture(t);
  const check = (fn: string, tail: string, count = 0) => run({ rule: "crash", file, fn, input: { piece: "[", count, tail } });
  for (const [tail, count, name] of [["type", 0, "TypeError"], ["range", 1001, "RangeError"], ["", 1000, "RangeError"]] as const) {
    const bad = await check("crashOnText", tail, count);
    assert.equal(bad.status, "HALT");
    assert.equal(bad.suspects[0].rule, "crash");
    assert.deepEqual(bad.suspects[0].input, { piece: "[", count, tail });
    assert.ok(typeof bad.suspects[0].got === "object" && bad.suspects[0].got && "name" in bad.suspects[0].got);
    assert.equal(bad.suspects[0].got.name, name);
  }
  const clean = { status: "PROCEED", suspects: [], checked: 1 };
  assert.deepEqual(await check("crashOnText", "", 1001), clean);
  assert.deepEqual(await check("noCrash", "rejected", 1), clean);
  assert.deepEqual(await check("noCrash", "returned"), clean);
  assert.deepEqual(await check("noCrash", "fake"), clean);
});

test("a hanging probe is a crash with its exact input, and the next job uses a new worker", async (t) => {
  const run = fixture(t);
  const input = { piece: "[", count: 2, tail: "text" };
  const options = { rule: "crash" as const, file, input };
  assert.deepEqual(await run({ ...options, fn: "loop" }), {
    status: "HALT", interrupted: true, suspects: [{ rule: "crash", fn: "loop", file, input,
      want: "call completes within 1000 ms", got: "call exceeded 1000 ms" }],
  });
  assert.deepEqual(await run({ ...options, fn: "noCrash" }), { status: "PROCEED", suspects: [], checked: 1 });
});
