import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openLog } from "../src/log.ts";
import { writeReport } from "../src/report.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, report: () => readFileSync(join(dir, "MORNING.md"), "utf8") };
}

const findings = { id: "F-001", function: "trim", file: "src/text.ts", rule: "front-text",
  input: { piece: "|", count: 42, tail: "xyz" }, want: "abc", got: null, callers: 4, verdict: "PROCEED", line: 12 };

function makeJournal(t: TestContext, dir: string) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
  const log = openLog(dir);
  const event = (type: string, data?: unknown) => log.append({ role: "crew", type, text: type, data });
  event("start");
  t.mock.timers.tick(1200);
  event("resumed");
  t.mock.timers.tick(200);
  event("fix-rejected", { findingId: "F-001", counterexample: [42, "|xyz"] });
  event("fix-merged", { findingId: "F-001", url: "https://example.test/fork/pull/7" });
  event("needs-human", { findingId: "F-003", reason: "Could not prove fix" });
  event("not-tested", { function: "parse", reason: "Timed out" });
  event("fix-rejected", { findingId: "F-002", counterexample: "PRIVATE_DO_NOT_SHOW" });
  event("not-tested", { private: true, reason: "PRIVATE_DO_NOT_SHOW" });
  event("run-result", { verdict: "HALT" });
}

test("report and issue drafts use verified inputs and only the summary comes from the model", async (t) => {
  const { dir, report } = fixture(t);
  makeJournal(t, dir);
  const folder = join(dir, "findings");
  mkdirSync(folder);
  writeFileSync(join(folder, "F-001.json"), JSON.stringify(findings));
  writeFileSync(join(folder, "F-002.json"), JSON.stringify({ ...findings, id: "F-002", private: true, function: "PRIVATE_DO_NOT_SHOW" }));
  writeFileSync(join(folder, "F-001.test.ts"), "assert.equal(trim(input), expected);\n");
  writeFileSync(join(folder, "F-002.test.ts"), "PRIVATE_DO_NOT_SHOW");
  const summary = "Review the recorded findings. The report explains the outcomes.";
  await writeReport(dir, { model: async () => summary });
  const text = report();
  for (const expected of ["**Result: HALT**", summary, "| trim | front-text |", '"count":42', "| 4 | fix-merged |",
    "https://example.test/fork/pull/7", "counterexample", "F-003: Could not prove fix", "parse: Timed out",
    "Start: 2026-01-01T00:00:00.000+00:00", "End: 2026-01-01T00:00:01.400+00:00", "1200 ms", "Restarts: 1"]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.doesNotMatch(text, /PRIVATE_DO_NOT_SHOW|F-002/);
  assert.deepEqual(readdirSync(join(dir, "drafts")), ["F-001.md"]);
  const draft = readFileSync(join(dir, "drafts/F-001.md"), "utf8");
  for (const expected of ["What happens", "Smallest reproduction", '"count": 42', "Expected", "Actual", ":12",
    "Failing test", "assert.equal(trim(input), expected);"]) assert.ok(draft.includes(expected), expected);
});

test("report does not use a broken journal", async (t) => {
  const { dir } = fixture(t);
  openLog(dir).append({ role: "crew", type: "start", text: "start" });
  appendFileSync(join(dir, "night.jsonl"), '{"partial":');
  await assert.rejects(writeReport(dir), /Invalid log at line 2/);
  assert.equal(existsSync(join(dir, "MORNING.md")), false);
});

test("junk and unresponsive models cannot supply facts or hide an unknown result", async (t) => {
  const { dir, report } = fixture(t);
  for (const model of [async () => "99 things happened. The run passed.", async () => new Promise<string>(() => {})]) {
    await writeReport(dir, { model, timeoutMs: 10 });
    assert.match(report(), /Result: UNKNOWN/);
    assert.match(report(), /Review the recorded outcomes and follow-up sections below\./);
    assert.doesNotMatch(report(), /99 things happened|run passed/);
  }
});
