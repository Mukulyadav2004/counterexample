import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openLog, verifyLog } from "../src/log.ts";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, journal: join(dir, "night.jsonl"), readable: join(dir, "night.log") };
}

const event = { role: "crew", type: "start", text: "Café 🧪\nready" };

test("reopening repairs a torn UTF-8 tail without changing earlier bytes", (t) => {
  const { dir, journal, readable } = fixture(t);
  const first = openLog(dir).append(event);
  assert.equal(first.seq, 1);
  assert.equal(first.prev, "0".repeat(64));
  assert.equal(first.data, null);
  assert.match(first.at, /[+-]\d\d:\d\d$/);
  const full = readFileSync(journal);
  const partial = Buffer.from('{"text":"é🧪').subarray(0, -1);
  appendFileSync(journal, partial);
  assert.deepEqual(verifyLog(journal), { ok: false, line: 2 });

  const reopened = openLog(dir);
  const repaired = readFileSync(journal);
  assert.deepEqual(repaired.subarray(0, full.length), full);
  const recovery = JSON.parse(repaired.subarray(full.length).toString("utf8"));
  assert.equal(recovery.seq, 2);
  assert.equal(recovery.type, "log-recovered");
  assert.deepEqual(recovery.data, { bytesDropped: partial.length });
  assert.equal(recovery.prev, createHash("sha256").update(full).digest("hex"));
  assert.equal(reopened.append(event).seq, 3);
  assert.deepEqual(verifyLog(journal), { ok: true, count: 3 });
  const lines = readFileSync(readable, "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /\[crew\/start\] Café 🧪\\nready/);
  assert.match(lines[1], /Dropped \d+ incomplete log bytes/);
});

function runVerify(...paths: string[]) {
  return spawnSync(process.execPath, ["src/cli.ts", "verify-log", ...paths], { encoding: "utf8", timeout: 10_000 });
}

test("verify-log reports the first broken link after a byte edit", (t) => {
  const { dir, journal } = fixture(t);
  const log = openLog(dir);
  log.append(event);
  log.append({ ...event, text: "done" });
  const valid = runVerify(journal);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /OK: 2 log entries/);

  const edited = readFileSync(journal, "utf8").replace("Café", "café");
  writeFileSync(journal, edited);
  assert.deepEqual(verifyLog(journal), { ok: false, line: 2 });
  assert.throws(() => openLog(dir), /Invalid log at line 2/);
  assert.equal(readFileSync(journal, "utf8"), edited);
  const invalid = runVerify(journal);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /Invalid log at line 2/);
});

test("verify-log distinguishes a missing or unreadable input from a broken link", (t) => {
  const { journal } = fixture(t);
  const missing = runVerify();
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stderr, /Usage: verify-log/);
  const unreadable = runVerify(journal);
  assert.equal(unreadable.status, 2, unreadable.stderr);
  assert.match(unreadable.stderr, /Cannot verify log/);
});
