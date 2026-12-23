import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { openLog, verifyLog } from "../src/log.ts";
import { writeStory } from "../src/story.ts";

function folder(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), ".test-story-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const story = (dir: string) => readFileSync(join(dir, "STORY.md"), "utf8");

test("an older log, in which every entry has the role crew, still shows who did what", (t) => {
  const dir = folder(t);
  cpSync(fileURLToPath(new URL("../runs/2026-12-23-official/night.jsonl", import.meta.url)), join(dir, "night.jsonl"));
  writeStory(dir);
  const text = story(dir);
  assert.match(text, /405 jobs in 6 h 17 min\. 3 chapters, 2 merged\./);
  assert.match(text, /## F-001: SseDecoder[^]*\| 06:10:54 \| Fixer \|[^]*\| 06:11:46 \| Prover \|[^]*\| 06:12:43 \| Gatekeeper \|[^]*\*\*Merged\*\*, <https:\/\/github\.com\/Mukulyadav2004\/omega\/pull\/1>/);
  const third = text.slice(text.indexOf("## F-003"));
  assert.match(third, /looks whether an earlier fix already covers it[^]*\*\*Closed\*\*/);
  assert.ok(!third.includes("Prover"), "a refused job passes through the later steps without work");
  assert.equal(verifyLog(join(dir, "night.jsonl")).ok, true);
});

test("a newer log is told in the words of the roles, with every attempt", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 23, 15) });
  const dir = folder(t);
  const log = openLog(dir);
  const add = (role: string, type: string, text: string, data: Record<string, unknown>) => { log.append({ role, type, text, data }); t.mock.timers.tick(5_000); };
  add("crew", "start", "start", { target: "omega", commit: "abc", functions: 10 });
  add("crew", "clean-up", "C-001", { findingId: "C-001", function: "readPairs", file: "a.ts", issues: 2 });
  for (const attempt of [1, 2]) {
    const jobId = `fix-C-001-${attempt}`;
    add("fixer", "step", "fix", { jobId, step: "fix" });
    add("fixer", "said", `C-001, attempt ${attempt}: Tirion changed the one file it may change`, { jobId, step: "fix" });
    add("prover", "step", "prove", { jobId, step: "prove" });
    if (attempt === 1) add("crew", "fix-rejected", "no", { findingId: "C-001", attempt, counterexample: { input: "a|b", old: 1, new: 2 } });
  }
  add("crew", "fix-merged", "yes", { findingId: "C-001", url: "https://example.test/fork/pull/3" });
  add("crew", "closed", "again", { findingId: "C-001" });
  writeStory(dir);
  const text = story(dir);
  assert.match(text, /picked 2 SonarQube issues in a\\\.ts/);
  assert.equal(text.split("Tirion changed the one file it may change \\(").length + text.split("Tirion changed the one file it may change (").length - 2, 2);
  assert.match(text, /\*\*Sent back\*\*: the answer changed for ` "a\\\|b" `: before ` 1 `, after ` 2 `/);
  assert.match(text, /\*\*Merged\*\*, <https:\/\/example\.test\/fork\/pull\/3>/);
  assert.ok(!text.includes("**Closed**"));
});

test("an empty log makes an empty story", (t) => {
  const dir = folder(t);
  writeStory(dir);
  assert.match(story(dir), /0 jobs in no time\. 0 chapters, 0 merged\./);
});
