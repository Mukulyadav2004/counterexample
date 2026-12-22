// Every known bug must be found. In the sample nothing else may be reported.
// In a real project an extra suspect is not a failure: it is listed as NEW, for a person to look at.
//   node selftest.mjs                    the sample project only, no download
//   node selftest.mjs /path/to/project   the sample and that project
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { HERE, loadTarget } from "./config.mjs";

const roots = [join(HERE, "targets/sample/repo"), ...process.argv.slice(2).map((path) => realpathSync(path))];
let failed = false;
for (const root of roots) {
  const target = loadTarget(root);
  for (const script of ["sweep", "chunks"]) {
    const run = spawnSync(process.execPath, [join(HERE, `${script}.mjs`), root], { encoding: "utf8" });
    const found = [...new Set([...run.stdout.matchAll(/^SUSPECT (\w+)/gm)].map((match) => match[1]))].sort();
    const expected = [...target.expected[script]].sort();
    const missed = expected.filter((name) => !found.includes(name)), extra = found.filter((name) => !expected.includes(name));
    const ok = run.status === 0 && missed.length === 0 && (extra.length === 0 || !target.strict);
    failed ||= !ok;
    console.log(`${ok ? "PASS" : "FAIL"} ${target.name} ${script}: found [${found.join(", ")}], expected [${expected.join(", ")}]${run.stderr ? `\n  ${run.stderr.trim()}` : ""}`);
    if (extra.length) console.log(`  NEW: ${extra.join(", ")}`);
  }
}
process.exitCode = failed ? 1 : 0;
