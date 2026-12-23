import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadTarget } from "../src/config.ts";
import { openCrew } from "../src/crew.ts";
import type { Job } from "../src/crew-queue.ts";
import { createCrewSteps } from "../src/crew-steps.ts";
import { fixesPaused } from "../src/fix.ts";

const source = "packages/p/src/subject.ts";
const generated = "packages/p/src/counterexample-F-001.test.ts";
const before = "export const count = (text: string) => text.trim().length;";
const after = "export const count = (text: string) => text.length;";
const config = { ...loadTarget("sample"), resetPaths: ["packages"],
  commands: { testCommand: "test-runner {package} {file} {source}" } };
const command = "test-runner @example/p src/counterexample-F-001.test.ts src/subject.ts";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function setup(t: TestContext) {
  const root = mkdtempSync(join(process.cwd(), ".test-fix-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [base, repo, dir, bin, home] = ["base", "fix", "run", "bin", "home"].map((name) => join(root, name));
  const capture = join(root, "args"), patch = join(root, "fix.patch");
  const findings = join(dir, "findings");
  for (const path of [join(base, dirname(source)), findings, bin, home]) mkdirSync(path, { recursive: true });
  writeFileSync(join(base, source), `${before}\n`);
  writeFileSync(join(base, "packages/p/package.json"), '{"name":"@example/p","type":"module"}\n');
  writeFileSync(join(base, ".gitignore"), "built/\n");
  git(base, "init", "-b", "main");
  git(base, "add", ".");
  git(base, "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  git(root, "clone", "--local", base, repo);
  writeFileSync(patch, `--- a/${source}\n+++ b/${source}\n@@ -1 +1 @@\n-${before}\n+${after}\n`);
  writeFileSync(join(bin, "tirion"), readFileSync(new URL("fixtures/fake-tirion.sh", import.meta.url)), { mode: 0o700 });
  writeFileSync(join(findings, "F-001.test.ts"), [
    'import assert from "node:assert/strict";', 'import { test } from "node:test";',
    `import * as subject from ${JSON.stringify(relative(findings, join(base, source)))};`,
    'test("count includes spaces", () => assert.equal(subject.count(" x "), 3));', "",
  ].join("\n"));
  const finding = (isPrivate = false) => writeFileSync(join(findings, "F-001.json"), JSON.stringify({
    function: "count", file: source, private: isPrivate,
  }));
  finding();
  setEnv(t, { PATH: `${bin}:${process.env.PATH}`, BASE_REPO: base, FIX_REPO: repo, FIXER_TIRION_HOME: home,
    FAKE_CAPTURE: capture, FAKE_PATCH: patch, FAKE_ACTION: "patch" });
  return { base, repo, dir, home, capture, finding };
}

function setEnv(t: TestContext, vars: Record<string, string>) {
  for (const [name, value] of Object.entries(vars)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
}

function tryFix(dir: string, key = "attempt", deadline = Date.now() + 10_000) {
  const job: Job = { id: key, kind: "fix", findingId: "F-001", counterexample: { input: " x " } };
  return createCrewSteps(config).fix!({ verdict: "PROCEED" }, { dir, key, deadline, job });
}

test("fix resets scoped changes, relocates the test, and accepts a source-only patch despite exit 1", async (t) => {
  const { base, repo, dir, home, capture } = setup(t);
  writeFileSync(join(repo, source), "staged\n");
  git(repo, "add", source);
  writeFileSync(join(repo, "packages/p/src/stale.ts"), "untracked\n");
  mkdirSync(join(repo, "built"));
  writeFileSync(join(repo, "built/output.js"), "already built\n");
  const baseHead = git(base, "rev-parse", "HEAD");
  assert.deepEqual(await tryFix(dir), { verdict: "PROCEED", findingId: "F-001", repo, file: source,
    test: generated, testCommand: command });
  assert.equal(git(repo, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
  assert.equal(git(repo, "rev-parse", "HEAD"), baseHead);
  assert.equal(git(base, "status", "--porcelain"), "");
  assert.equal(readFileSync(join(base, source), "utf8"), `${before}\n`);
  assert.equal(readFileSync(join(repo, source), "utf8"), `${after}\n`);
  assert.equal(readFileSync(join(repo, "built/output.js"), "utf8"), "already built\n");
  const regression = spawnSync(process.execPath, ["--test", generated], { cwd: repo, encoding: "utf8" });
  assert.equal(regression.status, 0, regression.stdout + regression.stderr);
  const args = readFileSync(capture, "utf8");
  for (const text of [source, generated, 'function "count"', command, '{"input":" x "}', "root cause",
    "Do not special-case", "Raising a limit is not a fix", "add any dependency"]) assert.ok(args.includes(text), text);
  assert.ok(!args.includes(before));
  assert.ok(args.endsWith(`--cd\n${repo}\n--mode\nbuild\n--access\nworkspace\n--prompt-permission-mode\nfail-on-ask\n--format\nresult-json\n--timeout\n900\n${home}\n`));
  assert.match(readFileSync(join(dir, "agent-attempt/stdout.log"), "utf8"), /model_steps/);
  assert.match(readFileSync(join(dir, "agent-attempt/stderr.log"), "utf8"), /fake agent stderr/);
  assert.equal(existsSync(join(dir, "agent.pid")), false);
  assert.equal((await tryFix(dir)).verdict, "UNKNOWN", "do not reset or rerun the same incomplete attempt");
  assert.equal((await tryFix(dir, "retry")).verdict, "PROCEED", "a new attempt starts from origin/main");
});

for (const [action, reason] of [["empty", "Empty source diff"], ["forbidden", "Another file changed"],
  ["outside", "Another file changed"], ["test", "Generated test changed"], ["stage-test", "Another file changed"],
  ["commit", "Checkout HEAD changed"]]) {
  test(`fix rejects ${action} even if the agent reports model activity`, async (t) => {
    const { dir } = setup(t);
    process.env.FAKE_ACTION = action;
    assert.deepEqual(await tryFix(dir), { verdict: "HALT", reason });
  });
}

test("the scoped reset leaves unrelated dirt alone and does not launch into it", async (t) => {
  const { dir, repo, capture } = setup(t);
  writeFileSync(join(repo, "outside.txt"), "leave alone\n");
  assert.equal((await tryFix(dir)).verdict, "UNKNOWN");
  assert.equal(readFileSync(join(repo, "outside.txt"), "utf8"), "leave alone\n");
  assert.equal(existsSync(capture), false);
});

test("private findings and aliases of BASE_REPO never start an agent or reset a checkout", async (t) => {
  const { base, repo, dir, capture, finding } = setup(t);
  writeFileSync(join(repo, source), "leave alone\n");
  finding(true);
  assert.deepEqual(await tryFix(dir), { verdict: "HALT", private: true });
  assert.equal(readFileSync(join(repo, source), "utf8"), "leave alone\n");
  finding();
  const alias = join(dir, "alias");
  symlinkSync(base, alias);
  process.env.FIX_REPO = alias;
  assert.equal((await tryFix(dir)).verdict, "HALT");
  assert.equal(existsSync(capture), false);
  assert.equal(git(base, "status", "--porcelain"), "");
});

test("fix records a live agent PID and times out its whole process group", async (t) => {
  const { dir, capture } = setup(t);
  process.env.FAKE_ACTION = "hang";
  const deadline = Date.now() + 1_000;
  const pending = tryFix(dir, "hang", deadline);
  const path = join(dir, "agent.pid");
  while (!existsSync(path) && Date.now() < deadline) await sleep(10);
  assert.ok(JSON.parse(readFileSync(path, "utf8")).pid > 1);
  assert.deepEqual(await pending, { verdict: "UNKNOWN", reason: "Fix agent timed out" });
  assert.equal(existsSync(path), false);
  await sleep(1_250);
  assert.equal(existsSync(`${capture}.late`), false);
});

test("a refusal goes to a human and an empty quota pauses fixes, neither counts as a wrong fix", async (t) => {
  const { dir } = setup(t);
  process.env.FAKE_ACTION = "refused";
  assert.deepEqual(await tryFix(dir, "refused"), { verdict: "HALT", refused: true, reason: "The model provider refused this request" });
  assert.equal(fixesPaused(dir), false);
  process.env.FAKE_ACTION = "quota";
  assert.deepEqual(await tryFix(dir, "quota"), { verdict: "UNKNOWN", reason: "The model did not answer" });
  assert.equal(fixesPaused(dir, Date.now() + 25 * 60_000), true);
});

test("five misses in the rolling window pause fix jobs without blocking ordinary work", async (t) => {
  const { dir, base, capture } = setup(t);
  for (let i = 0; i <= 13; i++) {
    const missed = [0, 2, 4, 6, 11, 12, 13].includes(i);
    process.env.FAKE_ACTION = missed ? "unreachable" : "empty";
    assert.equal((await tryFix(dir, `call-${i}`)).verdict, missed ? "UNKNOWN" : "HALT");
    assert.equal(fixesPaused(dir), i === 13, `after agent run ${i + 1}`);
  }
  const pausedUntil = JSON.parse(readFileSync(join(dir, "fix-agent-history.json"), "utf8")).pausedUntil;
  assert.ok(pausedUntil > Date.now() + 299_000);
  assert.equal(fixesPaused(dir, pausedUntil), false);
  rmSync(capture);
  assert.equal((await tryFix(dir, "paused")).verdict, "UNKNOWN");
  assert.equal(existsSync(capture), false);
  const crew = openCrew(dir, base, config, { replay: () => ({ verdict: "PROCEED" }) });
  crew.queue.add([{ id: "fix-waiting", kind: "fix", findingId: "F-001" }, { id: "replay-ready", kind: "replay" }]);
  const next = await crew.runNext(Date.now() + 5_000);
  assert.equal(next?.job.id, "replay-ready");
  crew.queue.finish({ id: "replay-ready" });
  assert.equal(await crew.startNext(Date.now() + 5_000), undefined);
  assert.equal(crew.queue.pending, 1);
});
