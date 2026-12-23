import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openQueue } from "../src/crew-queue.ts";
import { runWorkflow } from "../src/crew-workflow.ts";
import { verifyLog } from "../src/log.ts";

test("a crew workflow returns the tool's JSON verdict and data", async (t) => {
  const dir = mkdtempSync(join(process.cwd(), ".test-crew-workflow-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = await runWorkflow({ dir, job: { id: "replay", kind: "replay" }, deadline: Date.now() + 10_000 }, {
    replay: () => ({ verdict: "HALT", detail: "mismatch" }),
  }, () => {}, () => {});
  assert.deepEqual(output, { verdict: "HALT", detail: "mismatch" });
});

const fixture = fileURLToPath(new URL("./fixtures/crew-crash.ts", import.meta.url));
const stages = ["fix", "prove", "open_pr", "gate", "merge"];

async function runCrew(dir: string, stopAt?: string) {
  const child = spawn(process.execPath, [fixture, dir, ...(stopAt ? [stopAt] : [])], {
    stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 40_000, killSignal: "SIGKILL",
  });
  let stderr = "";
  let killedAt = false;
  assert.ok(child.stderr);
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.on("message", (message) => {
    if (stopAt && message === stopAt) killedAt = child.kill("SIGKILL");
  });
  const [code, signal] = await once(child, "close");
  return { code, signal, stderr, killedAt };
}

for (const [index, stage] of stages.entries()) {
  test(`crew resumes after SIGKILL during ${stage} without repeating effects`, async (t) => {
    const dir = mkdtempSync(join(process.cwd(), ".test-crew-crash-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));

    const crashed = await runCrew(dir, stage);
    assert.equal(crashed.killedAt, true, crashed.stderr);
    assert.equal(crashed.code, null);
    assert.equal(crashed.signal, "SIGKILL");
    assert.equal(openQueue(dir).active?.id, "crash-test");

    const resumed = await runCrew(dir);
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.equal(resumed.signal, null);
    assert.equal(readFileSync(join(dir, "effects.txt"), "utf8"), `${stages.join("\n")}\n`);
    assert.equal(openQueue(dir).done, 1);
    assert.match(readFileSync(join(dir, "night.log"), "utf8"),
      new RegExp(`resumed crash-test at ${stage}, ${index} finished steps kept, 0 repeated`));
    assert.deepEqual(verifyLog(join(dir, "night.jsonl")), { ok: true, count: stages.length + 2 });
  });
}
