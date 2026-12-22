import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { env, loadTarget } from "../src/config.ts";

test("loadTarget loads both targets with defaults", () => {
  const sample = loadTarget("sample");
  assert.equal(sample.packageName, "counterexample-sample");
  assert.deepEqual(sample.workspaces, ["packages/*"]);
  assert.deepEqual(sample.resetPaths, []);
  assert.equal(sample.strict, true);
  assert.deepEqual(sample.sources, ["src"]);
  assert.deepEqual(sample.commands, {});
  assert.deepEqual(sample.expected, {
    sweep: ["findLink"],
    chunks: ["LineReader"],
  });

  const omega = loadTarget("omega");
  assert.equal(omega.packageName, "@future-agi/omega-workspace");
  assert.equal(omega.upstream, "future-agi/omega");
  assert.equal(omega.fork, "Mukulyadav2004/omega");
  assert.equal(omega.commit, "7a8d395b");
  assert.equal(omega.sonarProjectKey, "Mukulyadav2004_omega");
  assert.deepEqual(omega.workspaces, ["packages/*"]);
  assert.deepEqual(omega.resetPaths, ["packages"]);
  assert.equal(omega.strict, false);
  assert.deepEqual(omega.expected.sweep, ["extractJsonFromReply", "extractStructuredOutput"]);
  assert.deepEqual(omega.expected.chunks, ["SseDecoder"]);
  assert.equal(typeof omega.commands.testCommand, "string");
  assert.equal(typeof omega.commands.typecheckCommand, "string");
  assert.equal(omega.commands.coverageCommand, undefined); // Omega has no coverage provider installed
});

test("loadTarget throws on missing required field", (t) => {
  const targetsDir = mkdtempSync(join(process.cwd(), ".test-targets-"));
  t.after(() => rmSync(targetsDir, { recursive: true, force: true }));

  const name = "missing-field";
  const dir = join(targetsDir, name);
  mkdirSync(dir);
  writeFileSync(
    join(dir, "counterexample.config.json"),
    JSON.stringify({ testTemplate: "test-template.txt" }, null, 2),
    "utf8",
  );

  assert.throws(() => loadTarget(name, targetsDir), /Missing required field: packageName/);
});

test("env throws on missing environment value", () => {
  const name = "THIS_ENV_SHOULD_NOT_EXIST__" + Math.random().toString(16).slice(2);
  assert.throws(() => env(name), new RegExp(`Missing required environment variable: ${name}`));
});
