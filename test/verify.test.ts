import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadTarget } from "../src/config.ts";
import { startWorker, type Suspect, type WorkerJob } from "../src/run-worker.ts";
import { findLink } from "../targets/sample/repo/src/links.ts";
import type { ReplayOptions } from "../src/verify-replay.ts";
import { groupFindings } from "../src/verify-source.ts";
import { verify } from "../src/verify.ts";

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const sample = {
  repoDir: path("../targets/sample/repo/"), config: loadTarget("sample"),
  adapters: path("../targets/sample/adapters.mjs"), timeoutMs: 5000,
};
const linkJob: WorkerJob = { rule: "front-text", file: "src/links.ts", fn: "findLink", limits: [] };

function temp(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-verify-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function detect(job: WorkerJob) {
  const worker = startWorker(sample.repoDir, sample.config);
  try {
    const response = await worker.run(job, sample);
    assert.equal(response.status, "HALT");
    const suspect = response.suspects.find(({ rule }) => rule === job.rule);
    assert.ok(suspect);
    return suspect;
  } finally { worker.close(); }
}

function readFinding(dir: string) {
  return JSON.parse(readFileSync(join(dir, "F-001.json"), "utf8"));
}

function runTest(dir: string) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const testRun = spawnSync(process.execPath, ["--test", join(dir, "F-001.test.ts")], { encoding: "utf8", timeout: 20_000, env });
  assert.ifError(testRun.error);
  assert.equal(testRun.status, 1, testRun.stderr || testRun.stdout);
  assert.match(testRun.stdout, /ERR_ASSERTION/);
  return testRun.stdout;
}

test("shrinks findLink to its first failing count and writes a runnable regression", async (t) => {
  const run = temp(t);
  const suspect = await detect(linkJob);
  assert.ok("count" in suspect.input && suspect.input.count > 41);
  assert.deepEqual(await verify([suspect], run, sample), { ids: ["F-001"], privateCount: 0, unknownCount: 0 });
  const dir = join(run, "findings");
  const finding = readFinding(dir);
  const { piece, count, tail } = finding.input;
  assert.equal(count, 40);
  assert.equal(findLink(piece.repeat(count - 1) + tail), finding.want);
  assert.notEqual(findLink(piece.repeat(count) + tail), finding.want);
  assert.deepEqual(finding, { id: "F-001", verdict: "PROCEED", function: "findLink", file: "src/links.ts",
    rule: "front-text", input: { piece, count, tail }, want: finding.want, got: { type: "undefined" },
    runs: 3, callers: 0, alsoAffects: [], commit: null, private: false });
  assert.match(runTest(dir), /findLink obeys front-text/);
});

test("confirms LineReader through the chunks rule and renders a failing test", async (t) => {
  const run = temp(t);
  const suspect = await detect({ rule: "chunks", fn: "LineReader", file: "src/lines.ts", adapters: sample.adapters });
  assert.deepEqual((await verify([suspect], run, sample)).ids, ["F-001"]);
  const dir = join(run, "findings");
  const finding = readFinding(dir);
  assert.equal(finding.rule, "chunks");
  assert.equal(finding.input.cut, 1);
  assert.match(runTest(dir), /LineReader obeys chunks/);
});

function fakeTarget(t: TestContext) {
  const root = temp(t);
  const repoDir = join(root, "repo");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  const options: ReplayOptions = { ...sample, repoDir, config: { ...sample.config, commit: "test-commit" } };
  return { root, options, write: (file: string, source: string) => writeFileSync(join(repoDir, "src", file), source) };
}

const textSuspect = (fn: string, got: Suspect["got"]): Suspect => ({
  file: "src/example.ts", fn, rule: "front-text", input: { piece: "x", count: 2, tail: "data" }, want: "data", got,
});

test("a varying wrong answer in fresh workers is UNKNOWN and writes nothing", async (t) => {
  const { root, write, options } = fakeTarget(t);
  write("example.ts", 'export const flaky = (text: string) => text.startsWith("xx") ? process.pid : "data";');
  const worker = startWorker(options.repoDir, options.config);
  const sampleRun = await worker.run({ file: "src/example.ts", fn: "flaky", input: "xxdata" }, options);
  worker.close();
  assert.ok(sampleRun.status === "PROCEED" && "value" in sampleRun);
  const run = join(root, "run");
  assert.deepEqual(await verify([textSuspect("flaky", sampleRun.value)], run, options), { ids: [], privateCount: 0, unknownCount: 1 });
  assert.equal(existsSync(run), false);
});

test("linked private findings leave no run artifacts and return only a count", async (t) => {
  const { root, write, options } = fakeTarget(t);
  const dir = join(root, "private"), run = join(root, "run");
  mkdirSync(run);
  const old = process.env.PRIVATE_DIR;
  process.env.PRIVATE_DIR = dir;
  t.after(() => { if (old === undefined) delete process.env.PRIVATE_DIR; else process.env.PRIVATE_DIR = old; });
  write("example.ts", 'export const redact = (text: string) => text.startsWith("xx") ? "wrong" : "data";');
  write("consumer.ts", 'export { redact as wrapper } from "./example.ts";');
  const source = textSuspect("redact", "wrong");
  const wrapper = { ...source, file: "src/consumer.ts", fn: "wrapper" };
  const result = await verify([wrapper, source], run, { ...options, shrinkBudgetMs: 0 });
  assert.deepEqual(result, { ids: [], privateCount: 1, unknownCount: 0 });
  assert.deepEqual(readdirSync(run), []);
  assert.deepEqual(readdirSync(dir).sort(), ["F-001.json", "F-001.test.ts"]);
  const finding = readFinding(dir);
  assert.equal(finding.private, true);
  assert.equal(finding.function, "redact");
  assert.equal(finding.callers, 1);
  assert.equal(finding.commit, "test-commit");
  assert.deepEqual(finding.alsoAffects, [{ file: wrapper.file, function: wrapper.fn }]);
});

test("an exhausted shrink budget preserves the original confirmed witness", async (t) => {
  const run = temp(t);
  const suspect = await detect(linkJob);
  assert.deepEqual(await verify([suspect], run, { ...sample, shrinkBudgetMs: 0 }), { ids: ["F-001"], privateCount: 0, unknownCount: 0 });
  const finding = readFinding(join(run, "findings"));
  assert.equal(finding.verdict, "PROCEED");
  assert.deepEqual(finding.input, suspect.input);
});

test("repeating verification, including after a restart, leaves existing artifacts untouched", async (t) => {
  const run = temp(t);
  const suspect = await detect(linkJob);
  assert.deepEqual((await verify([suspect], run, { ...sample, shrinkBudgetMs: 0 })).ids, ["F-001"]);
  const dir = join(run, "findings");
  const snapshot = () => readdirSync(dir).sort().map((name) => [name, statSync(join(dir, name)).mtimeMs, readFileSync(join(dir, name), "utf8")]);
  const before = snapshot();
  // This call can shrink farther than the first call without assigning a new ID.
  assert.deepEqual((await verify([suspect], run, sample)).ids, []);
  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", `
    import { verify } from './src/verify.ts';
    console.log(JSON.stringify(await verify(...JSON.parse(process.argv[1]))));
  `, JSON.stringify([[suspect], run, { ...sample, shrinkBudgetMs: 0 }])], { encoding: "utf8", timeout: 60_000 });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  assert.deepEqual(JSON.parse(child.stdout), { ids: [], privateCount: 0, unknownCount: 0 });
  assert.deepEqual(snapshot(), before);
});

test("the source index is lazy and reused for one checkout", async (t) => {
  const { root, write, options } = fakeTarget(t);
  const run = join(root, "run");
  assert.deepEqual(await verify([], run, options), { ids: [], privateCount: 0, unknownCount: 0 });
  assert.equal(existsSync(run), false);
  write("consumer.ts", "export const reference = boring;");
  const suspect = textSuspect("boring", "wrong");
  assert.equal(groupFindings(options.repoDir, options.config, [suspect])[0].callers, 1);
  write("another.ts", "export const another = boring;");
  assert.equal(groupFindings(options.repoDir, options.config, [suspect])[0].callers, 1);
});
