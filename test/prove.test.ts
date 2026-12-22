import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadTarget } from "../src/config.ts";
import { prove, type Finding } from "../src/prove.ts";
import { startWorker } from "../src/run-worker.ts";
import { verify } from "../src/verify.ts";

const config = loadTarget("sample");
const sample = fileURLToPath(new URL("../targets/sample/repo", import.meta.url));
const adapters = fileURLToPath(new URL("../targets/sample/adapters.mjs", import.meta.url));
const links = "src/links.ts";
const seed = 7;

function git(cwd: string, ...args: string[]) {
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "ignore" });
}

async function setup(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(process.cwd(), ".test-prove-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [base, fixed, dir] = ["base", "fixed", "run"].map((name) => join(root, name));
  cpSync(sample, base, { recursive: true });
  mkdirSync(dir);
  git(base, "init", "-b", "main");
  git(base, "add", ".");
  git(base, "commit", "-m", "sample");
  git(root, "clone", "--local", base, fixed);
  const worker = startWorker(base, config);
  try {
    const found = await worker.run({ rule: "front-text", file: links, fn: "findLink", limits: [40] }, { timeoutMs: 20_000 });
    assert.equal(found.status, "HALT");
    if (found.status === "HALT") await verify(found.suspects, dir, { repoDir: base, config, adapters, timeoutMs: 20_000 });
  } finally { worker.close(); }
  const finding: Finding = JSON.parse(readFileSync(join(dir, "findings/F-001.json"), "utf8"));
  const edit = (from: string, to: string, file = links) => {
    const before = readFileSync(join(fixed, file), "utf8");
    assert.ok(before.includes(from), from);
    writeFileSync(join(fixed, file), before.replace(from, () => to));
  };
  const test = join(fixed, "src/counterexample-F-001.test.ts");
  const generated = readFileSync(join(dir, "findings/F-001.test.ts"), "utf8").replace(/from "[^"]*links\.ts"/, 'from "./links.ts"');
  writeFileSync(test, generated);
  const run = (change = config) => prove(finding, base, fixed, { config: change, dir, seed, deadline: Date.now() + 90_000 });
  return { edit, run };
}

test("a correct fix is proven", async (t) => {
  const { edit, run } = await setup(t);
  edit(".slice(0, MAX_WORDS)", "");
  const proof = await run();
  assert.equal(proof.verdict, "PROCEED", JSON.stringify(proof));
  assert.equal(proof.counts.random, 20_000);
  assert.equal(proof.counts.confirmed, 3);
  assert.equal(proof.seed, seed);
  assert.match(proof.baseCommit ?? "", /^[0-9a-f]{40}$/);
  assert.notEqual(proof.baseSha256, proof.fixedSha256);
});

test("raising the limit is rejected with a counterexample", async (t) => {
  const { edit, run } = await setup(t);
  edit("MAX_WORDS = 40", "MAX_WORDS = 200");
  const proof = await run();
  assert.equal(proof.verdict, "HALT");
  assert.equal(proof.failed, "old versus new");
  assert.ok(proof.counterexample);
});

test("a fix that breaks a short input is rejected", async (t) => {
  const { edit, run } = await setup(t);
  edit("return text.split(/\\s+/).slice(0, MAX_WORDS)", 'if (text === "") return "none";\n  return text.split(/\\s+/)');
  const proof = await run();
  assert.equal(proof.verdict, "HALT");
  assert.deepEqual((proof.counterexample as { input: string }).input, "");
});

test("a change to another file is rejected before anything runs", async (t) => {
  const { edit, run } = await setup(t);
  edit(".slice(0, MAX_WORDS)", "");
  edit("class LineReader", "class  LineReader", "src/lines.ts");
  const proof = await run();
  assert.equal(proof.verdict, "HALT");
  assert.equal(proof.failed, "Another file changed");
});

test("a project check that fails on the base as well is UNKNOWN, never PROCEED", async (t) => {
  const { edit, run } = await setup(t);
  edit(".slice(0, MAX_WORDS)", "");
  const proof = await run({ ...config, commands: { typecheckCommand: "exit 3" } });
  assert.equal(proof.verdict, "UNKNOWN");
});
