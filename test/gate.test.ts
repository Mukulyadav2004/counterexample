import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadTarget } from "../src/config.ts";
import { openQueue, saveJson } from "../src/crew-queue.ts";
import { runWorkflow, type StepContext, type StepResult } from "../src/crew-workflow.ts";
import { createGateSteps } from "../src/gate.ts";
import { fixOutcome, logOpened } from "../src/night-fixes.ts";

const token = "fake-sonar-secret-never-log";
const file = "packages/example/src/source.ts";
const generated = "packages/example/src/counterexample-F-001.test.ts";
const fixed = "export const f = () => 1;\n";
const job = { id: "fix-F-001-1", kind: "fix", findingId: "F-001", attempt: 1 } as const;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test",
  "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function fakeSonar(t: TestContext, status?: string) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${token}`);
    const path = req.url!;
    requests.push(path);
    if (path === "/api/ce/task?id=task12") {
      res.end(JSON.stringify({ task: { status: requests.length < 2 ? "PENDING" : "SUCCESS", analysisId: "analysis12" } }));
    } else if (path === "/api/qualitygates/project_status?analysisId=analysis12" && status) {
      res.end(JSON.stringify({ projectStatus: { status } }));
    } else if (path.startsWith("/api/issues/search?componentKeys=example_project&pullRequest=12&issueStatuses=OPEN%2CCONFIRMED&")) {
      res.end(JSON.stringify({ issues: [{ rule: "typescript:S123", line: 8, message: `Simplify this (${token})`, ignored: true }] }));
    } else { res.writeHead(404); res.end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { requests, host: `http://127.0.0.1:${address.port}` };
}

function checkout(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), ".test-gate-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [base, repo, fork, dir, bin] = ["base", "fix", "fork.git", "run", "bin"].map((name) => join(root, name));
  mkdirSync(join(base, "packages/example/src"), { recursive: true });
  mkdirSync(join(dir, "findings"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(base, "packages/example/package.json"), '{"name":"example"}');
  writeFileSync(join(base, ".gitignore"), "coverage/\n");
  writeFileSync(join(base, file), "export const f = () => 0;\n");
  git(base, "init", "-b", "main");
  git(base, "add", ".");
  git(base, "commit", "-m", "Baseline");
  git(root, "clone", "--bare", base, fork);
  git(root, "clone", fork, repo);
  // The product commits as the user of the checkout. A CI runner has none.
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "checkout", "--detach", "origin/main");
  const baseCommit = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, file), fixed);
  writeFileSync(join(repo, generated), "// generated regression test\n");
  copyFileSync(join(repo, generated), join(dir, "findings/F-001.test.ts"));
  saveJson(join(dir, "findings"), "F-001.json", { id: "F-001", file, function: "f", rule: "front-text",
    input: "@person https://github.com/other/source/issues/2", want: 1, got: 0 });
  saveJson(dir, "proof-fix.json", { verdict: "PROCEED", finding: "F-001", baseCommit, seed: 19, counts: { random: 20_000 },
    fixedSha256: createHash("sha256").update(fixed).digest("hex") });
  for (const name of ["gh", "npx"]) {
    const executable = join(bin, name);
    copyFileSync(new URL("./fixtures/gate-command.mjs", import.meta.url), executable);
    chmodSync(executable, 0o700);
  }
  return { base, repo, fork, dir, bin, baseCommit };
}

async function setup(t: TestContext, status?: string, withCoverage = false) {
  const { host, requests } = await fakeSonar(t, status);
  const paths = checkout(t);
  const { base, repo, fork, bin, dir } = paths;
  const variables = { BASE_REPO: base, FIX_REPO: repo, PATH: `${bin}:${process.env.PATH}`, SONAR_HOST_URL: host,
    SONAR_ORG: "example_org", SONAR_TOKEN: token, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.test",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.test" };
  for (const [key, value] of Object.entries(variables)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const config = { ...loadTarget("sample"), fork, upstream: "other/source", sonarProjectKey: "example_project", resetPaths: ["packages"],
    commands: withCoverage ? { coverageCommand: `mkdir -p coverage && printf 'SF:%s\\nend_of_record\\n' "$PWD/packages/example/{source}" > coverage/lcov.info` } : {} };
  const steps = createGateSteps(config, { pollMs: 10 });
  const context: StepContext = { job, dir, key: "publication", deadline: Date.now() + 10_000 };
  const input: StepResult = { verdict: "PROCEED", findingId: "F-001", repo, file, test: generated, proof: "proof-fix.json",
    seed: 19, counts: { random: 20_000 }, closes: ["F-002"] };
  const commands = (): { tool: string; args: string[] }[] => readFileSync(join(repo, ".git/commands"), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const state = () => JSON.parse(readFileSync(join(repo, ".git/pull.json"), "utf8")).state;
  return { ...paths, config, input, context, steps, commands, requests, state };
}

test("green publishes, reuses the PR, merges once, fetches and scans main with coverage", async (t) => {
  const f = await setup(t, "OK", true);
  const opened = await f.steps.open_pr(f.input, f.context);
  assert.equal(opened.verdict, "PROCEED", JSON.stringify(opened));
  assert.equal(opened.number, 12);
  assert.equal(opened.branch, "night/run-F-001-1");
  assert.deepEqual(await f.steps.open_pr(f.input, f.context), opened);
  const result = await f.steps.gate(opened, f.context);
  assert.equal(result.verdict, "PROCEED", JSON.stringify(result));
  assert.ok(!existsSync(join(f.repo, ".scannerwork")));
  assert.equal((await f.steps.merge(result, f.context)).mainScanFailed, false);
  assert.equal((await f.steps.merge(result, f.context)).url, opened.url);
  assert.equal(f.state(), "MERGED");
  assert.equal(git(f.repo, "show", `origin/main:${file}`), fixed.trim());
  assert.equal(git(f.repo, "rev-list", "--count", `${f.baseCommit}..origin/main`), "1");
  assert.deepEqual(git(f.repo, "diff", "--name-only", f.baseCommit, "origin/main").split("\n"), [generated, file]);
  assert.ok(!existsSync(join(f.repo, ".scannerwork")));
  const calls = f.commands();
  assert.equal(calls.filter(({ args }) => args[1] === "create").length, 1);
  assert.equal(calls.filter(({ args }) => args[1] === "merge").length, 1);
  assert.equal(calls.filter(({ tool }) => tool === "npx").length, 2);
  const body = calls.find(({ args }) => args[1] === "create")!.args;
  const text = body[body.indexOf("--body") + 1];
  assert.match(text, /Smallest input:.*person/);
  assert.match(text, /Want: 1\n.*Got: 0\n.*Proof counts:.*20000.*\n.*Seed: 19/);
  assert.ok(text.includes(f.baseCommit) && !text.includes("@") && !text.includes("other/source"));
  assert.ok(!JSON.stringify({ calls, result }).includes(token));
});

for (const status of ["ERROR", "NONE", undefined]) {
  test(`${status ?? "no answer"} never merges`, async (t) => {
    const f = await setup(t, status);
    const opened = await f.steps.open_pr(f.input, f.context);
    assert.equal(opened.verdict, "PROCEED", JSON.stringify(opened));
    const context = { ...f.context, deadline: Date.now() + 1_500 };
    const result = await f.steps.gate(opened, context);
    assert.equal(result.verdict, status === "ERROR" ? "HALT" : "UNKNOWN", JSON.stringify(result));
    assert.equal((await f.steps.merge(opened, f.context)).verdict, "UNKNOWN");
    await f.steps.merge(result, f.context);
    assert.equal(f.state(), "OPEN");
    assert.equal(f.requests.some((path) => path.includes("analysisId=analysis12")), true);
    assert.ok(!f.commands().some(({ args }) => args[1] === "merge"));
    if (status === "ERROR") assert.deepEqual(result.counterexample, { check: "SonarQube",
      issues: [{ rule: "typescript:S123", line: 8, message: "Simplify this ([redacted])" }] });
    assert.ok(!JSON.stringify(result).includes(token));
  });
}

test("each step refuses an unsafe fork without calling gh or the scanner", async (t) => {
  const f = await setup(t, "OK");
  for (const config of [{ ...f.config, upstream: f.fork }, { ...f.config, fork: "/wrong-fork" }]) {
    for (const step of Object.values(createGateSteps(config))) assert.equal((await step(f.input, f.context)).verdict, "UNKNOWN");
  }
  git(f.repo, "remote", "add", "upstream", f.fork);
  assert.match(String((await f.steps.open_pr(f.input, f.context)).reason), /push must be disabled/);
  assert.ok(!existsSync(join(f.repo, ".git/commands")));
});

test("failed scan is UNKNOWN, cleans scannerwork and does not leak diagnostics", async (t) => {
  const f = await setup(t, "OK");
  const opened = await f.steps.open_pr(f.input, f.context);
  writeFileSync(join(f.repo, ".git/broken-scan"), "");
  const outcome = await f.steps.gate(opened, f.context);
  assert.equal(outcome.verdict, "UNKNOWN");
  assert.equal(outcome.reason, "Sonar scan failed");
  assert.ok(!existsSync(join(f.repo, ".scannerwork")));
  assert.ok(!JSON.stringify(outcome).includes(token));
  assert.equal(f.state(), "OPEN");
});

test("an inconclusive publication retries the gate and merged closures survive reopening the queue", async (t) => {
  const f = await setup(t, "OK");
  const opened = await f.steps.open_pr(f.input, f.context);
  const events: { type: string; data: Record<string, unknown> }[] = [];
  const log = { once(type: string, _text: string, data: Record<string, unknown>) { events.push({ type, data }); } };
  const { retry } = fixOutcome(job, { ...opened, verdict: "UNKNOWN" }, log, true);
  assert.ok(retry?.publication);
  logOpened(f.dir, retry, log);
  const mustNotRun = () => assert.fail("Already published fix ran again");
  const result = await runWorkflow({ ...f.context, job: retry }, { ...f.steps, fix: mustNotRun, prove: mustNotRun, open_pr: mustNotRun },
    () => {}, () => {});
  assert.equal(result.verdict, "PROCEED", JSON.stringify(result));
  const queue = openQueue(f.dir);
  queue.add([retry, { ...job, id: "fix-F-002-1", findingId: "F-002" }, { ...job, id: "fix-F-003-1", findingId: "F-003" }]);
  assert.equal(queue.startNext()?.id, retry.id);
  queue.finish({ id: retry.id, ...fixOutcome(retry, result, log, true) });
  assert.equal(openQueue(f.dir).startNext()?.findingId, "F-003");
  assert.deepEqual(events.filter(({ type }) => ["fix-opened", "fix-merged", "closed"].includes(type)), [
    { type: "fix-opened", data: { findingId: "F-001", url: opened.url } }, { type: "fix-merged", data: { findingId: "F-001", url: opened.url } },
    { type: "closed", data: { findingId: "F-002" } },
  ]);
});

test("in a file that SonarQube has read on main, one new issue sends a green pull request back", async (t) => {
  const f = await setup(t, "OK");
  const opened = await f.steps.open_pr(f.input, f.context);
  assert.equal((await f.steps.gate(opened, f.context)).verdict, "PROCEED"); // it cannot tell new from old here
  saveJson(f.dir, "sonar-scope.json", [{ file, fn: "f" }]);
  const result = await f.steps.gate(opened, f.context);
  assert.equal(result.verdict, "HALT", JSON.stringify(result));
  assert.deepEqual(result.counterexample, { check: "SonarQube",
    issues: [{ rule: "typescript:S123", line: 8, message: "Simplify this ([redacted])" }] });
});

test("a clean-up gets a pull request of its own and leaves the scan of main to the next round", async (t) => {
  const f = await setup(t, "OK");
  const test = generated.replace("F-001", "C-001");
  renameSync(join(f.repo, generated), join(f.repo, test));
  copyFileSync(join(f.repo, test), join(f.dir, "findings/C-001.test.ts"));
  const proof = JSON.parse(readFileSync(join(f.dir, "proof-fix.json"), "utf8"));
  saveJson(f.dir, "proof-fix.json", { ...proof, finding: "C-001", counts: { compared: 20_205 } });
  saveJson(join(f.dir, "findings"), "C-001.json", { id: "C-001", file, function: "f", rule: "sonarqube", texts: ["a"],
    issues: [{ key: "K", rule: "typescript:S8786", line: 1, message: "Simplify @this", minutes: 5 }] });
  const context = { ...f.context, job: { id: "fix-C-001-1", kind: "fix", findingId: "C-001", attempt: 1 } as const };
  const opened = await f.steps.open_pr({ ...f.input, findingId: "C-001", test }, context);
  assert.equal(opened.branch, "night/run-C-001-1", JSON.stringify(opened));
  const green = await f.steps.gate(opened, context);
  saveJson(f.dir, "sonar-scope.json", [{ file, fn: "f" }]);
  assert.equal((await f.steps.merge(green, context)).mainScanFailed, false);
  assert.equal(f.state(), "MERGED");
  const calls = f.commands();
  assert.equal(calls.filter(({ tool }) => tool === "npx").length, 1);
  const args = calls.find((call) => call.args[1] === "create")!.args;
  assert.equal(args[args.indexOf("--title") + 1], "Clean up f (1 SonarQube issue)");
  assert.match(args[args.indexOf("--body") + 1], /Line 1, typescript:S8786: "Simplify \\u0040this"\n.*same answer to 20,205 texts/);
});
