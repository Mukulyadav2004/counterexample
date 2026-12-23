import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("selftest finds exactly the bundled sample bugs, without using BASE_REPO", () => {
  const run = spawnSync(process.execPath, ["src/cli.ts", "selftest", "--sample-only"], {
    encoding: "utf8", env: { ...process.env, BASE_REPO: "not-a-checkout" }, timeout: 60_000,
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /sample.*front-text.*PASS.*findLink/);
  assert.match(run.stdout, /sample.*chunks.*PASS.*LineReader/);
  assert.doesNotMatch(run.stdout, /omega|findLinkSafely|SafeLineReader/);
  assert.equal(run.stdout.trimEnd().split("\n").at(-1), "SELFTEST PASS");
});
