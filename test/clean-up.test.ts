import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { mixed, roundSize, spell } from "../src/clean-up.ts";
import { loadTarget, type TargetConfig } from "../src/config.ts";
import { openCrew } from "../src/crew.ts";
import { createCrewSteps } from "../src/crew-steps.ts";
import { runWorkflow, type StepResult } from "../src/crew-workflow.ts";
import { changedOutside, functionSpan } from "../src/function-span.ts";
import { prove, type Finding } from "../src/prove.ts";
import { said } from "../src/roles.ts";
import type { Candidate } from "../src/sonar-issues.ts";
import { openLog } from "../src/log.ts";
import { writeReport } from "../src/report.ts";

const token = "fake-sonar-secret-never-log";
const file = "packages/example/src/pairs.ts";
const source = `const LIMIT = 9;

/** Reads lines of the form "key: value". */
export function readPairs(text: string): Record<string, string> {
  const pairs: Record<string, string> = {};
  for (const line of text.split("\\n")) {
    const match = /^([A-Za-z0-9_]+):\\s*(.*)$/.exec(line);
    if (match) pairs[match[1]] = match[2];
  }
  return pairs;
}

export function firstWords(text: string, count = LIMIT) { return text.split(" ").slice(0, count); }

export function always(text: string) { return text.length > -1; }
`;
const tests = `import { readPairs, always } from "./pairs.ts";
readPairs("a: 1\\nb: 2"); readPairs("name: Omega"); readPairs("no pair here"); readPairs("a_b: x y z\\n\\nlast:");
readPairs("one: 1\\none: 2"); always("a"); always("b"); always("c: 3");
`;
const issue = (line: number, rule = "typescript:S6353", effort = "5min") =>
  ({ key: `${rule}-${line}`, rule, line, message: `Simplify this (${token})`, effort, component: `example_project:${file}` });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test",
  "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function setEnv(t: TestContext, variables: Record<string, string>) {
  for (const [key, value] of Object.entries(variables)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
}

async function setup(t: TestContext, issues: unknown[]) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), ".test-clean-up-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [base, fix, dir, bin] = ["base", "fix", "run", "bin"].map((name) => join(root, name));
  for (const folder of [join(base, "packages/example/src"), dir, bin]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(base, "packages/example/package.json"), '{"name":"example"}');
  writeFileSync(join(base, file), source);
  writeFileSync(join(base, file.replace(".ts", ".test.ts")), tests);
  git(base, "init", "-b", "main");
  git(base, "add", ".");
  git(base, "commit", "-m", "Baseline");
  git(root, "clone", "--local", base, fix);
  writeFileSync(join(bin, "npx"), `#!/bin/sh\nprintf '%s\\n' "$@" > "${root}/scan.txt"\nmkdir -p .scannerwork\necho "ceTaskUrl=$SONAR_URL/api/ce/task?id=task1" > .scannerwork/report-task.txt\n`, { mode: 0o700 });
  let polls = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://sonar");
    if (url.pathname === "/api/ce/task") return res.end(JSON.stringify({ task: { status: polls++ ? "SUCCESS" : "PENDING", analysisId: "a1" } }));
    if (url.pathname === "/api/issues/search" && url.searchParams.get("componentKeys") === "example_project" && url.searchParams.get("branch") === "main") {
      return res.end(JSON.stringify({ issues, paging: { total: issues.length } }));
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const host = `http://127.0.0.1:${address.port}`;
  // The scanner gets no other variables, so the stand-in finds the address in its own text.
  writeFileSync(join(bin, "npx"), readFileSync(join(bin, "npx"), "utf8").replace("$SONAR_URL", host), { mode: 0o700 });
  setEnv(t, { BASE_REPO: base, FIX_REPO: fix, PATH: `${bin}:${process.env.PATH}`, SONAR_HOST_URL: host, SONAR_ORG: "example_org", SONAR_TOKEN: token });
  const config: TargetConfig = { ...loadTarget("omega"), fork: "/fork", upstream: "other/source", sonarProjectKey: "example_project",
    commands: { testCommand: "true {file}" } };
  const steps = createCrewSteps(config);
  const round = (id = "sonar-1") => runWorkflow({ job: { id, kind: "sonar" }, dir, deadline: Date.now() + 60_000 }, steps, () => {}, () => {});
  return { root, base, fix, dir, config, steps, round };
}

test("a round reads SonarQube, picks only what it can compare, and pins the answers of today", async (t) => {
  const f = await setup(t, [issue(7), issue(13), issue(15), issue(1)]);
  const result = await f.round();
  assert.equal(result.verdict, "PROCEED", JSON.stringify(result));
  assert.deepEqual([result.open, result.inReach, result.functions, result.picked], [4, 2, 2, ["C-001"]]);
  assert.deepEqual(result.leftAlone, { "the texts of the tests do not reach enough different answers": 1 }); // always() has one answer
  const record = JSON.parse(readFileSync(join(f.dir, "findings/C-001.json"), "utf8"));
  assert.deepEqual([record.function, record.file, record.rule, record.issues.length], ["readPairs", file, "sonarqube", 1]);
  assert.ok(!JSON.stringify([result, record]).includes(token));
  const pinned = readFileSync(join(f.dir, "findings/C-001.test.ts"), "utf8");
  assert.match(pinned, /\["name: Omega", \{"name": "Omega"\}\]/);
  assert.match(pinned, /deepStrictEqual\(subject\["readPairs"\]\(input\), want\)/);
  assert.match(readFileSync(join(f.root, "scan.txt"), "utf8"), /-Dsonar\.inclusions=packages\/example\/src\/pairs\.ts\n[^]*-Dsonar\.branch\.name=main/);
  const second = await f.round("sonar-2");
  assert.deepEqual([second.picked, second.gone, second.left], [[], [], ["C-001"]]); // one try per function and night
});

test("the prover lets a clean-up through only when every answer stays the same", async (t) => {
  const f = await setup(t, [issue(7)]);
  await f.round();
  const finding: Finding = JSON.parse(readFileSync(join(f.dir, "findings/C-001.json"), "utf8"));
  const attempt = async (change: (text: string) => string) => {
    git(f.fix, "checkout", "--", ".");
    writeFileSync(join(f.fix, file), change(source));
    return prove(finding, f.base, f.fix, { config: f.config, dir: f.dir, seed: 7, deadline: Date.now() + 90_000 });
  };
  const good = await attempt((text) => text.replace("[A-Za-z0-9_]", String.raw`\w`));
  assert.equal(good.verdict, "PROCEED", JSON.stringify(good));
  assert.equal(good.counts.random, 20_000);
  const wrong = await attempt((text) => text.replace("[A-Za-z0-9_]", "[A-Za-z0-9]"));
  assert.equal(wrong.verdict, "HALT");
  assert.equal(wrong.failed, "old versus new");
  const silent = await attempt((text) => text.replace("if (match)", "// NOSONAR\n    if (match)"));
  assert.deepEqual([silent.verdict, silent.failed], ["HALT", "The change silences SonarQube with a comment"]);
  const outside = await attempt((text) => text.replace("LIMIT = 9", "LIMIT = 8").replace("[A-Za-z0-9_]", String.raw`\w`));
  assert.deepEqual([outside.verdict, outside.failed], ["HALT", "Something outside the function changed"]);
});

test("no answer from SonarQube is UNKNOWN and picks nothing", async (t) => {
  const f = await setup(t, [{ rule: 5 }]);
  assert.deepEqual(await f.round(), { verdict: "UNKNOWN", reason: "Invalid SonarQube issue" });
});

test("helpers of its own are allowed, other changes are not", () => {
  const helper = source.replace("/** Reads", "const pair = /^(\\w+):\\s*(.*)$/;\n\n/** Reads").replace(/\/\^\(\[A-Za-z0-9_\]\+\):\\s\*\(\.\*\)\$\//, "pair");
  assert.equal(changedOutside(source, helper, "readPairs"), undefined);
  assert.equal(changedOutside(source, `${source}export const extra = 1;\n`, "readPairs"), "Something outside the function changed");
  assert.equal(changedOutside(source, source.replace("LIMIT = 9", "LIMIT = 8"), "readPairs"), "Something outside the function changed");
  assert.equal(changedOutside(source, source.replace("export function readPairs", "function readPairs"), "readPairs"), "The export of the function changed");
  assert.equal(changedOutside(source, source.replace("function readPairs", "function other"), "readPairs"), "The function is gone or declared twice");
  assert.deepEqual([functionSpan(source, "readPairs")?.first, functionSpan(source, "firstWords")?.params], [4, 2]);
});

test("the kinds of issues take turns and the cheap ones go first", () => {
  const candidate = (fn: string, rule: string, minutes: number): Candidate => ({ file: "a.ts", fn, issues: [{ key: fn, rule, line: 1, message: "", minutes }] });
  const order = mixed([candidate("slow", "S1", 30), candidate("quick", "S1", 5), candidate("other", "S2", 20)]);
  assert.deepEqual(order.map(({ fn }) => fn), ["quick", "other", "slow"]);
  assert.ok(roundSize > 0);
});

test("a test can only pin answers that it can spell", () => {
  assert.equal(spell({ type: "object", entries: [["a", [1, null, "x"]], ["b", { type: "undefined" }]] }), '{"a": [1, null, "x"], "b": undefined}');
  assert.equal(spell({ type: "map", entries: [] }), undefined);
  assert.equal(spell([{ type: "bigint", value: "1" }]), undefined);
});

test("clean-up rounds go on until there is nothing left to pick, and stop after three lost ones", async (t) => {
  for (const [answers, rounds] of [[[["C-001"], [], ["C-002"]], 2], [[null, null, null, null], 3]] as const) {
    const dir = mkdtempSync(join(process.cwd(), ".test-clean-up-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let n = 0;
    const crew = openCrew(dir, dir, { sources: [] }, { read_sonar: (input) => input,
      pick: (): StepResult => { const picked = answers[n++]; return picked ? { verdict: "PROCEED", picked: [...picked] } : { verdict: "UNKNOWN", reason: "no answer" }; } },
      undefined, { hunt: false, cleanUp: true });
    for (;;) {
      const done = await crew.runNext(Date.now() + 3_600_000);
      if (!done) break;
      crew.queue.finish({ id: done.job.id });
    }
    assert.equal(n, rounds);
    const log = readFileSync(join(dir, "night.log"), "utf8");
    assert.match(log, /\[inspector\/step\] read_sonar: sonar-1\n/);
  }
});

test("the last minutes of the night go to one more look at SonarQube, and no clean-up starts after it", async (t) => {
  const dir = mkdtempSync(join(process.cwd(), ".test-clean-up-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pass = (input: StepResult) => input;
  const asked: unknown[] = [];
  const crew = openCrew(dir, dir, { sources: [] }, { read_sonar: pass, fix: pass, prove: pass, open_pr: pass, gate: pass, merge: pass,
    pick: (_input, { job }) => { asked.push(job.payload ?? null); return { verdict: "PROCEED", picked: ["C-001", "C-002"] }; } }, undefined, { hunt: false, cleanUp: true });
  crew.queue.finish({ id: (await crew.runNext(Date.now() + 3_600_000))!.job.id });
  crew.queue.add(["C-001", "C-002"].map((findingId) => ({ id: `fix-${findingId}-1`, kind: "fix" as const, findingId })));
  const soon = Date.now() + 60_000;
  crew.queue.finish({ id: (await crew.runNext(soon))!.job.id });
  assert.equal(await crew.runNext(soon), undefined);
  assert.deepEqual(asked, [null, { last: true }]);
  assert.equal(crew.queue.pending, 2);
});

test("the log says in words who decided what", () => {
  assert.equal(said("prove", { verdict: "PROCEED", counts: { compared: 20_103 } }), "old and new answered the same 20,103 inputs as they should");
  assert.equal(said("gate", { verdict: "HALT", counterexample: { check: "SonarQube", issues: [{}, {}] } }), "SonarQube refused it: 2 issues");
  assert.equal(said("prove", { verdict: "HALT", counterexample: { input: "a", old: 1, new: 2 } }), "refused, an answer changed");
  assert.equal(said("fix", { verdict: "UNKNOWN", reason: "Fix agent timed out" }), "no verdict: Fix agent timed out");
  assert.equal(said("fix", { verdict: "HALT", private: true }), undefined);
});

test("the morning report tells what was cleaned, what went wrong and what is left", async (t) => {
  const dir = mkdtempSync(join(process.cwd(), ".test-clean-up-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of ["findings", "steps"]) mkdirSync(join(dir, folder));
  const names = ["readPairs", "firstLine", "lastLine"];
  names.forEach((name, i) => writeFileSync(join(dir, `findings/C-00${i + 1}.json`), JSON.stringify({ id: `C-00${i + 1}`, function: name, file,
    rule: "sonarqube", issues: [issue(7), issue(8, "typescript:S8786")], texts: ["a"] })));
  writeFileSync(join(dir, "steps/fix-C-001-2-prove-2.json"), JSON.stringify({ verdict: "PROCEED", counts: { compared: 20_205 } }));
  const log = openLog(dir);
  const event = (type: string, data: Record<string, unknown> = {}) => log.append({ role: "crew", type, text: type, data });
  event("start", { duty: "clean-up", functions: 10 });
  event("sonar-round", { open: 484, inReach: 60, functions: 41, files: 900, picked: ["C-001", "C-002", "C-003"], leftAlone: { "it does not answer the same twice": 2 } });
  event("fix-rejected", { findingId: "C-001", attempt: 1, counterexample: { input: "a|b", old: ["a"], new: [], expected: ["a"] } });
  event("fix-merged", { findingId: "C-001", url: "https://github.com/example/fork/pull/3" });
  event("fix-rejected", { findingId: "C-002", attempt: 1, counterexample: { check: "SonarQube", issues: [{ rule: "typescript:S8786" }] } });
  event("needs-human", { findingId: "C-002", reason: "Three rejected fixes" });
  await new Promise((done) => setTimeout(done, 5));
  event("sonar-round", { open: 482, inReach: 58, functions: 40, files: 900, picked: [], leftAlone: {}, gone: ["C-001"], left: ["C-002", "C-003"] });
  await writeReport(dir);
  const report = readFileSync(join(dir, "MORNING.md"), "utf8");
  assert.match(report, /This night the crew only cleaned up what SonarQube reports/);
  assert.match(report, /\*\*SonarQube clean-up: 1 function cleaned and merged, 2 issues, and every answer stayed the same\. 2 attempts refused on the way, 1 given up\.\*\*/);
  assert.match(report, /\*\*Closest call:\*\* readPairs\. .*passed the type check and every test of the project.*It went back, and the next version was right\./);
  assert.match(report, /\| C-001 \| readPairs \| 2 \(S6353, S8786\) \| 20,205 \| 1 \| merged, gone in SonarQube, <https:\/\/github\.com\/example\/fork\/pull\/3> \|/);
  assert.match(report, /\| C-002 .* given up, needs you \|/);
  assert.match(report, /C-002, attempt 1: SonarQube said no: 1 new issue \(S8786\)/);
  assert.match(report, /found 484 open issues\. 60 of them are inside 41 functions/);
  assert.match(report, /Open issues, round by round: 484 at .*, 482 at /);
  assert.match(report, /2 functions: it does not answer the same twice/);
  assert.ok(!report.includes("bugs found") && !report.includes("Nothing was found"));
});
