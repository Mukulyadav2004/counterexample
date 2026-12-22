import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

function runCli(command: string) {
  return spawnSync(process.execPath, ["src/cli.ts", command], {
    encoding: "utf8",
    cwd: process.cwd(),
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

test("CLI lists configured targets and exits 0", () => {
  const result = runCli("targets");

  assert.equal(result.status, 0);
  const targets = result.stdout.trim().split("\n");
  assert.ok(targets.includes("omega"));
  assert.ok(targets.includes("sample"));
  assert.deepEqual(targets, [...targets].sort());
});
