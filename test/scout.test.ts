import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openCrew } from "../src/crew.ts";
import type { StepTable } from "../src/crew-workflow.ts";
import { openLog, readLog } from "../src/log.ts";
import { createScout, rankTargets, recordTried } from "../src/scout.ts";

const config = { sources: ["src"] };
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-scout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "src", "tests"), { recursive: true });
  const high = join(repo, "src", "high.ts");
  writeFileSync(high, "const LIMIT = 40; export function high(s: string) { return s.slice(0, LIMIT); }");
  const low = join(repo, "src", "low.ts");
  writeFileSync(low, "export function low(s: string) { return s; }");
  const past = new Date(Date.now() - 15 * 86_400_000);
  utimesSync(low, past, past);
  return { dir, repo, high };
}

test("scoring caps caller weight, excludes tests and expires tried penalties when code changes", (t) => {
  const { dir, repo, high } = fixture(t);
  for (let i = 0; i < 6; i++) writeFileSync(join(repo, "src", `caller-${i}.ts`), "import { high } from './high.ts'; high(''); high('');");
  writeFileSync(join(repo, "src/tests", "x.ts"), "high('');");
  writeFileSync(join(repo, "src", "x.test.ts"), "high('');");
  const rank = () => rankTargets(dir, repo, config);
  const [first, second] = rank();
  assert.deepEqual([first.fn, first.score, first.callers, second.fn, second.score], ["high", 10, 6, "low", 0]);
  recordTried(dir, first);
  assert.equal(rank()[0].score, 5);
  writeFileSync(high, "const LIMIT = 50; export function high(s: string) { return s.slice(0, LIMIT); }");
  assert.equal(rank()[0].score, 10);
});

test("scout sends only ten candidates, caps output, accepts one index, and logs the decision", async (t) => {
  const { dir, repo } = fixture(t);
  for (let i = 0; i < 12; i++) writeFileSync(join(repo, "src", `extra-${i}.ts`), `export function extra${i}(s: string) { return s; }`);
  const scout = createScout(dir, repo, config, openLog(dir), { model: async (prompt, cap) => {
    assert.equal(cap, 16);
    const candidates = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
    if (candidates.length !== 10) return "invalid";
    return " 1\n";
  } });
  assert.equal((await scout.pick())?.fn, rankTargets(dir, repo, config)[1].fn);
  assert.equal(readLog(dir)[0].type, "model-pick");
});

test("junk and silence fall back; a success resets the streak and reopening preserves disablement", async (t) => {
  const { dir, repo } = fixture(t);
  let calls = 0;
  let timedOut: AbortSignal | undefined;
  const model = async (_prompt: string, _cap: number, signal: AbortSignal) => {
    calls++;
    if (calls === 2) return "1";
    if (calls === 4) { timedOut = signal; return new Promise<string>(() => {}); }
    return calls === 5 ? "9" : "0 or 1";
  };
  let scout = createScout(dir, repo, config, openLog(dir), { model, timeoutMs: 10 });
  for (const expected of ["high", "low", "high", "high", "high"]) assert.equal((await scout.pick())?.fn, expected);
  assert.equal(timedOut?.aborted, true);
  scout = createScout(dir, repo, config, openLog(dir), { model });
  assert.equal((await scout.pick())?.fn, "high");
  assert.equal(calls, 5);
  assert.deepEqual(readLog(dir).map(({ type }) => type), ["model-fallback", "model-pick", "model-fallback",
    "model-fallback", "model-fallback", "model-skipped"]);
  assert.deepEqual(readLog(dir)[3].data, { reason: "no-answer", failures: 2 });
});

test("the crew scouts when the queue empties, then resumes the same job without scouting again", async (t) => {
  const { dir, repo } = fixture(t);
  let calls = 0;
  const steps: StepTable = { deep: (input) => input,
    verify: () => ({ verdict: "PROCEED" }), record: () => ({ verdict: "PROCEED" }) };
  const model = { model: async () => { calls++; return "1"; } };
  const crew = openCrew(dir, repo, config, steps, model);
  const deadline = Date.now() + 10_000;
  crew.queue.add([{ kind: "sweep", id: "first" }]);
  assert.equal((await crew.startNext(deadline))?.id, "first");
  assert.equal(calls, 0);
  crew.queue.finish({ id: "first" });
  const deep = await crew.runNext(deadline);
  assert.equal(deep?.result.verdict, "PROCEED");
  assert.equal(deep.job.payload?.fn, "low");
  assert.equal(typeof deep.job.payload?.seed, "number");
  const resumed = openCrew(dir, repo, config, steps, model);
  assert.deepEqual(await resumed.startNext(deadline), deep.job);
  assert.equal(calls, 1);
  assert.equal(rankTargets(dir, repo, config).find(({ fn }) => fn === "low")?.score, -5);
});
