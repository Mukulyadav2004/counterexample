import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { once } from "../src/steps.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-steps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runStep(dir: string) {
  const code = `
    import { appendFileSync } from "node:fs";
    import { join } from "node:path";
    import { once } from "./src/steps.ts";
    const dir = process.argv[1];
    const result = await once(dir, "job-step-1", async () => {
      appendFileSync(join(dir, "calls"), "called\\n");
      return { answer: await Promise.resolve(42) };
    });
    console.log(JSON.stringify(result));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code, dir], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("once reuses a result across two sequential processes", (t) => {
  const dir = fixture(t);
  assert.deepEqual(runStep(dir), { value: { answer: 42 }, reused: false });
  assert.deepEqual(runStep(dir), { value: { answer: 42 }, reused: true });
  assert.equal(readFileSync(join(dir, "calls"), "utf8"), "called\n");
});

test("failed steps can be retried; corrupt saved values fail without rerunning", async (t) => {
  const dir = fixture(t);
  await assert.rejects(once(dir, "step", () => { throw new Error("step failed"); }), /step failed/);
  assert.deepEqual(await once(dir, "step", () => null), { value: null, reused: false });
  assert.deepEqual(await once(dir, "step", () => assert.fail("reran")), { value: null, reused: true });
  writeFileSync(join(dir, "step.json"), "{");
  await assert.rejects(once(dir, "step", () => assert.fail("reran")), SyntaxError);
  await assert.rejects(once(dir, "../outside", () => assert.fail("ran")), /Invalid step key/);
  await assert.rejects(once(dir, "undefined", () => undefined), /must return a JSON value/);
});
