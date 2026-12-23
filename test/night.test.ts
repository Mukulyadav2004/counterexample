import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { openQueue, saveJson } from "../src/crew-queue.ts";
import { openLog, readLog } from "../src/log.ts";

function temp(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-night-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function command(args: string[], root: string, hours = "0.0125") {
  const child = spawn(process.execPath, ["src/cli.ts", ...args], {
    env: { ...process.env, TARGET: "sample", RUNS_DIR: root, HOURS: hours, OLLAMA_MODEL: "", PRIVATE_DIR: join(root, "private") },
    stdio: ["ignore", "pipe", "pipe"], timeout: 90_000, killSignal: "SIGKILL",
  });
  let stderr = "", stdout = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  const closed = once(child, "close").then(([code, signal]) => ({ code, signal, stderr, stdout }));
  return { child, closed };
}

async function until<T>(check: () => T | undefined, timeout: number) {
  const deadline = Date.now() + timeout;
  do {
    const value = check();
    if (value !== undefined) return value;
    await sleep(20);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for the night log event");
}

function rows(dir: string) {
  const text = readFileSync(join(dir, "jobs.jsonl"), "utf8");
  return text.slice(0, text.lastIndexOf("\n") + 1).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { action: string; id: string; failed?: boolean });
}

async function killAfterFinding(root: string) {
  const first = command(["night"], root);
  try {
    const dir = await until(() => {
      const [name] = readdirSync(root);
      if (!name) return;
      const path = join(root, name, "night.log");
      if (existsSync(path) && readFileSync(path, "utf8").includes("[crew/finding]")) return join(root, name);
    }, 80_000);
    assert.ok(first.child.kill("SIGKILL"));
    assert.equal((await first.closed).signal, "SIGKILL");
    return dir;
  } finally {
    first.child.kill("SIGKILL");
    await first.closed;
  }
}

test("night survives SIGKILL and finishes the original timed run without repeating completed jobs", { timeout: 200_000 }, async (t) => {
  const root = temp(t);
  const dir = await killAfterFinding(root);
  const before = readFileSync(join(dir, "run.json"), "utf8");
  const finished = new Set(rows(dir).filter(({ action }) => action === "finish").map(({ id }) => id));
  const lastSeq = readFileSync(join(dir, "night.jsonl"), "utf8").split("\n").length - 1;
  // If the restart incorrectly uses HOURS, it will be killed by the child timeout instead of exiting normally.
  const restarted = await command(["night"], root, "1").closed;
  assert.equal(restarted.code, 0, restarted.stderr);
  assert.deepEqual(readdirSync(root), [dir.slice(root.length + 1)]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")), { ...JSON.parse(before), finished: true });
  const history = readLog(dir);
  const findings = history.filter(({ type }) => type === "finding").map(({ data }) => (data as { function: string }).function);
  assert.deepEqual(findings.sort(), ["LineReader", "findLink"]);
  const files = readdirSync(join(dir, "findings")).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 2);
  assert.equal(history.filter(({ type }) => type === "start").length, 1);
  assert.ok(history.some(({ type }) => type === "restart"));
  const end = history.find(({ type }) => type === "end")!;
  const { startedAt, hours } = JSON.parse(before);
  assert.ok(Date.parse(end.at) >= Date.parse(startedAt) + hours * 3_600_000);
  for (const action of ["start", "finish"]) {
    const ids = rows(dir).filter((row) => row.action === action).map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length, `job journal repeated ${action}`);
  }
  for (const { data } of history.filter(({ seq, type }) => seq > lastSeq && type === "step")) {
    assert.ok(!finished.has((data as { jobId: string }).jobId), "already finished job ran again");
  }
  const verified = await command(["verify-log", join(dir, "night.jsonl")], root).closed;
  assert.equal(verified.code, 0, verified.stderr);
  assert.match(verified.stdout, /^OK:/);
  assert.match(readFileSync(join(dir, "MORNING.md"), "utf8"), /# Morning report/);
});

test("resume without an unfinished run exits 2 without creating a folder", async (t) => {
  const root = temp(t);
  const result = await command(["resume"], root, "").closed;
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /No unfinished run for sample/);
  assert.deepEqual(readdirSync(root), []);
});

test("resume selects the newest unfinished run folder", async (t) => {
  const root = temp(t);
  const older = join(root, "2026-12-23-06-10-39.938");
  const newer = join(root, "2026-12-23-06-10-39.939");
  const run = { target: "sample", commit: null, startedAt: "2000-01-01T00:00:00.000Z", hours: 1 };
  for (const dir of [older, newer]) {
    mkdirSync(dir);
    saveJson(dir, "run.json", run);
  }

  const result = await command(["resume"], root).closed;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(newer, "run.json"), "utf8")), { ...run, finished: true });
  assert.deepEqual(JSON.parse(readFileSync(join(older, "run.json"), "utf8")), run);
});

test("resume fails a repeatedly active job and a throwing job, then continues the sweep", { timeout: 90_000 }, async (t) => {
  const root = temp(t);
  const dir = join(root, "2026-01-01-00-00-00.000");
  mkdirSync(dir);
  const queue = openQueue(dir);
  queue.add([{ id: "stuck", kind: "fix" }, { id: "throws", kind: "fix" }]);
  queue.startNext();
  openLog(dir).append({ role: "crew", type: "restart", text: "Previous restart", data: { jobId: "stuck" } });
  saveJson(dir, "run.json", { target: "sample", commit: null, startedAt: new Date().toISOString(), hours: 0.006 });

  const result = await command(["resume"], root).closed;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(rows(dir).filter(({ failed }) => failed).map(({ id }) => id), ["stuck", "throws"]);
  const history = readLog(dir);
  assert.match(history.find(({ type }) => type === "job-failed")!.text, /Still active/);
  const thrown = history.find(({ type, text }) => type === "job-failed" && text.includes("Job execution threw"));
  assert.ok(thrown);
  assert.ok(history.some(({ seq, type, text }) => seq > thrown.seq && type === "step" && text.startsWith("fuzz:")));
});

test("SIGTERM logs the interruption and releases the lock without finishing", async (t) => {
  const root = temp(t);
  const running = command(["night"], root);
  try {
    const dir = await until(() => {
      const [name] = readdirSync(root);
      if (name && existsSync(join(root, name, "night.log"))) return join(root, name);
    }, 60_000);
    assert.ok(running.child.kill("SIGTERM"));
    const result = await running.closed;
    assert.equal(result.code, 143, result.stderr);
    assert.equal(readLog(dir).at(-1)?.type, "signal");
    assert.equal(JSON.parse(readFileSync(join(dir, "crew.lock", "0.json"), "utf8")).released, true);
    assert.equal(JSON.parse(readFileSync(join(dir, "run.json"), "utf8")).finished, undefined);
  } finally {
    running.child.kill("SIGKILL");
    await running.closed;
  }
});
