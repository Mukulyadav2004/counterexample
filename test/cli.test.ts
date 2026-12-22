import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

function runCli(command: string, env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, ["src/cli.ts", command], {
    encoding: "utf8",
    cwd: process.cwd(),
    env,
  });
}

test("CLI prints command list and exits 2 on unknown command", () => {
  const result = runCli("definitely-not-a-command");

  assert.equal(result.status, 2);
  const commands = result.stdout.trim().split("\n");
  assert.ok(commands.includes("targets"));
  assert.ok(!commands.includes("typecheck"));
});

test("CLI prints not built yet and exits 2 for a stub command", () => {
  const result = runCli("selftest");

  assert.equal(result.status, 2);
  assert.equal(result.stdout.trim(), "not built yet");
});

const loaderRepo = fileURLToPath(new URL("./fixtures/loader/", import.meta.url));
const sampleTargets = "findLink src/links.ts limits=40\nfindLinkSafely src/links.ts limits=40\n";

test("CLI lists functions and relative paths in the bundled sample repo", () => {
  const result = runCli("targets", { TARGET: "sample" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, sampleTargets);
});

test("CLI uses the bundled sample repo even when BASE_REPO is inherited", () => {
  const result = runCli("targets", { TARGET: "sample", BASE_REPO: loaderRepo });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, sampleTargets);
});

test("CLI scans BASE_REPO using the configured source folders", () => {
  const result = runCli("targets", { TARGET: "omega", BASE_REPO: loaderRepo });
  assert.equal(result.status, 0, result.stderr);
  const names = ["clean", "counted", "write", "loop", "throws", "special", "network", "environment", "alias"];
  assert.equal(result.stdout, names.map((fn) => `${fn} packages/caller/src/functions.ts limits=4,20000\n`).join(""));
});

test("CLI fails if BASE_REPO does not exist", () => {
  const result = runCli("targets", { TARGET: "omega", BASE_REPO: "test/fixtures/loader/absent" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Not a repository directory/);
});
