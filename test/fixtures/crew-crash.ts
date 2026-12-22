import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { openQueue } from "../../src/crew-queue.ts";
import { runWorkflow, type CrewStep } from "../../src/crew-workflow.ts";
import { writeDurably } from "../../src/durable-file.ts";
import { acquireLock } from "../../src/lock.ts";
import { openLog } from "../../src/log.ts";

const [, , dir, stopAt] = process.argv;
const lock = acquireLock(dir);
try {
  const log = openLog(dir);
  const queue = openQueue(dir);
  if (stopAt) queue.add([{ id: "crash-test", kind: "fix" }]);
  const job = queue.startNext();
  assert.ok(job);
  if (!stopAt) assert.ok(lock.tookOver);

  const effect = (name: string): CrewStep => async (input) => {
    if (name === stopAt) {
      log.append({ role: "crew", type: "interrupted", text: `Entered ${name}` });
      process.send!(name);
      await setTimeout(30_000);
      assert.fail("Parent did not kill the crew");
    }
    writeDurably(join(dir, "effects.txt"), `${name}\n`, "a");
    log.append({ role: "crew", type: "effect", text: name });
    return input;
  };
  const output = await runWorkflow({ job, dir, deadline: Date.now() + 30_000 }, {
    fix: effect("fix"), prove: effect("prove"), open_pr: effect("open_pr"), gate: effect("gate"), merge: effect("merge"),
  }, () => {}, (step, kept) => {
    log.append({ role: "crew", type: "resumed", text: `resumed ${job.id} at ${step}, ${kept} finished steps kept, 0 repeated` });
  });
  assert.equal(output.verdict, "PROCEED");
  queue.finish({ id: job.id });
} finally {
  lock.release();
}
