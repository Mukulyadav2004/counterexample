import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("CLI prints command list and exits 2 on unknown command", () => {
  const result = spawnSync(process.execPath, ["src/cli.ts", "definitely-not-a-command"], {
    encoding: "utf8",
    cwd: process.cwd(),
  });

  assert.equal(result.status, 2);
  assert.ok((result.stdout ?? "").includes("typecheck"));
});
