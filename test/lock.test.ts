import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { acquireLock } from "../src/lock.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runAcquire(dir: string) {
  const code = `
    import { acquireLock } from "./src/lock.ts";
    const { owner, tookOver } = acquireLock(process.argv[1]);
    console.log(JSON.stringify({ owner, tookOver }));
  `;
  return spawnSync(process.execPath, ["--input-type=module", "--eval", code, dir], { encoding: "utf8", timeout: 10_000 });
}

test("a live PID blocks a second process; release permits reacquisition", (t) => {
  const dir = fixture(t);
  const first = acquireLock(dir);
  const record = JSON.parse(readFileSync(join(dir, "crew.lock", "0.json"), "utf8"));
  assert.equal(record.pid, process.pid);
  assert.equal(record.startedAt, first.owner.startedAt);
  const rival = runAcquire(dir);
  assert.equal(rival.status, 1, rival.stderr);
  assert.match(rival.stderr, new RegExp(`locked by live PID ${process.pid}\\b`));
  first.release();
  const next = acquireLock(dir);
  first.release();
  assert.equal(next.tookOver, null);
  assert.throws(() => acquireLock(dir), /locked by live PID/);
  next.release();
});

test("a process takes over a dead PID's lock and reports the old owner", (t) => {
  const dir = fixture(t);
  const first = runAcquire(dir);
  assert.equal(first.status, 0, first.stderr);
  const { owner, tookOver } = JSON.parse(first.stdout);
  assert.equal(owner.pid, first.pid);
  assert.equal(tookOver, null);
  const second = runAcquire(dir);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).tookOver, owner);
  assert.match(second.stderr, new RegExp(`Taking over run lock from dead PID ${first.pid}\\b`));
});
