import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadTarget, targetRepoDir } from "../src/config.ts";
import type { Job } from "../src/crew-queue.ts";
import { createCrewSteps, createSweepJobs } from "../src/crew-steps.ts";
import { runWorkflow } from "../src/crew-workflow.ts";
import { listTargets } from "../src/manifest.ts";
import { adapterList } from "../src/rules.ts";

const config = loadTarget("sample");
const adapters = fileURLToPath(new URL("../targets/sample/adapters.mjs", import.meta.url));
const noop = () => {};

function temp(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-crew-steps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function deepJob(fn: string): Job {
  return { id: "deep-link", kind: "deep", payload: { file: "src/links.ts", fn, limits: [40], seed: 12345 } };
}

test("sample sweep jobs cover each adapter and function once, adapters first", async () => {
  const jobs = await createSweepJobs(config);
  const expectedAdapters = (await adapterList(adapters)).map(({ file, name: fn }) => ({ file, fn }));
  const repo = targetRepoDir(config.name);
  const functions = listTargets(repo, config).map(({ file, fn, limits }) => ({ file: relative(repo, file), fn, limits }));
  assert.deepEqual(jobs.slice(0, expectedAdapters.length).map((job) => job.payload), expectedAdapters.map((adapter) => ({ adapter })));
  assert.deepEqual(jobs.slice(expectedAdapters.length).flatMap((job) => job.payload?.functions), functions);
  assert.ok(jobs.every(({ kind }) => kind === "sweep"));
  assert.equal(new Set(jobs.map(({ id }) => id)).size, jobs.length);
  assert.deepEqual(await createSweepJobs(config), jobs);
});

test("sweep batches at 40 and prioritizes numeric limits even in the last file", async (t) => {
  const repo = temp(t);
  const old = process.env.BASE_REPO;
  process.env.BASE_REPO = repo;
  t.after(() => { if (old === undefined) delete process.env.BASE_REPO; else process.env.BASE_REPO = old; });
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/plain.ts"), Array.from({ length: 80 }, (_, i) => `export const f${i} = (x: string) => x;`).join("\n"));
  writeFileSync(join(repo, "src/with-limit.ts"), "const LIMIT = 40; export const priority = (x: string) => x.slice(0, LIMIT);");
  const batches = (await createSweepJobs({ ...config, name: "crew-test-fixture" })).map(({ payload }) => {
    assert.ok(Array.isArray(payload?.functions));
    return payload.functions;
  });
  assert.deepEqual(batches.map(({ length }) => length), [40, 40, 1]);
  assert.deepEqual(batches[0][0], { file: "src/with-limit.ts", fn: "priority", limits: [40] });
});

for (const [fn, rule] of [["findLink", "front-text"], ["LineReader", "chunks"]]) {
  test(`a sample sweep workflow writes the ${fn} finding`, async (t) => {
    const dir = temp(t);
    const jobs = await createSweepJobs(config);
    const job = jobs.find(({ payload }) => rule === "chunks" ? !Array.isArray(payload?.functions) : Array.isArray(payload?.functions));
    assert.ok(job);
    const result = await runWorkflow({ job, dir, deadline: Date.now() + 30_000 }, createCrewSteps(config), noop, noop);
    assert.deepEqual(result, { verdict: "PROCEED", ids: ["F-001"], privateCount: 0, unknownCount: 0, unknownReasons: {} });
    const finding = JSON.parse(readFileSync(join(dir, "findings", "F-001.json"), "utf8"));
    assert.equal(finding.function, fn);
    assert.equal(finding.rule, rule);
    assert.ok(existsSync(join(dir, "findings", "F-001.test.ts")));
  });
}

test("fuzz counts a failed load and continues to the next function", async (t) => {
  const dir = temp(t);
  const job: Job = { id: "partial", kind: "sweep", payload: { functions: [
    { file: "missing.ts", fn: "missing", limits: [] }, { file: "src/links.ts", fn: "findLink", limits: [40] },
  ] } };
  const steps = createCrewSteps(config);
  const result = await runWorkflow({ job, dir, deadline: Date.now() + 30_000 }, steps, noop, noop);
  assert.deepEqual(result, { verdict: "UNKNOWN", ids: ["F-001"], privateCount: 0, unknownCount: 1,
    unknownReasons: { "module load failed": 1 } });
});

test("deep reuses the front-text rule with reproducible generated probes", async (t) => {
  const dir = temp(t);
  const deep = createCrewSteps(config).deep!;
  const context = { job: deepJob("findLink"), dir, key: "deep", deadline: Date.now() + 10_000 };
  const first = await deep({ verdict: "PROCEED" }, context);
  assert.deepEqual(await deep({ verdict: "PROCEED" }, context), first);
  assert.equal(first.unknownCount, 0);
  assert.ok(Array.isArray(first.suspects));
  assert.equal(first.suspects.length, 1);
  const [suspect] = first.suspects;
  assert.ok(suspect && typeof suspect === "object" && !Array.isArray(suspect));
  assert.equal(suspect.rule, "front-text");
  const { input } = suspect;
  assert.ok(input && typeof input === "object" && !Array.isArray(input) && typeof input.tail === "string");
  assert.match(input.tail, /^https:\/\/a\.b\/\d+$/);
  assert.equal(suspect.want, input.tail);
});

test("deep finds nothing on the correct function and stops at the job deadline", async (t) => {
  const dir = temp(t);
  const job = deepJob("findLinkSafely");
  const steps = createCrewSteps(config);
  const started = Date.now();
  const result = await runWorkflow({ job, dir, deadline: started + 6_000 }, steps, noop, noop);
  assert.ok(Date.now() - started < 12_000, "the job must not run for the full 60-second budget");
  assert.deepEqual(result, { verdict: "PROCEED", ids: [], privateCount: 0, unknownCount: 0, unknownReasons: {} });
  assert.equal(existsSync(join(dir, "findings")), false);
});

test("an expired deep job is UNKNOWN rather than a clean result", async (t) => {
  const dir = temp(t);
  const result = await runWorkflow({ job: deepJob("findLinkSafely"), dir, deadline: Date.now() - 1 }, createCrewSteps(config), noop, noop);
  assert.deepEqual(result, { verdict: "UNKNOWN", ids: [], privateCount: 0, unknownCount: 1,
    unknownReasons: { "job deadline reached": 1 } });
});
