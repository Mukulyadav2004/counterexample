// The pull-the-plug test on the small sample project: npm run plug
// It starts the crew, kills it in the middle of a job, starts it again with the same command, and checks the log.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const target = "sample";
const runs = mkdtempSync(join(tmpdir(), "counterexample-plug-"));
const env = { ...process.env, TARGET: target, HOURS: process.env.HOURS || "0.03", RUNS_DIR: runs, OLLAMA_MODEL: "" };
for (const name of ["FIX_REPO", "FIXER_TIRION_HOME", "SONAR_TOKEN", "SONAR_ORG"]) delete env[name];
const c = (n, s) => `\x1b[${n}m${s}\x1b[0m`;
const banner = (n, s) => console.log(`\n${c(`1;${n}`, `=== ${s} ===`)}\n`);
const names = new Map();
const job = (id) => { if (!id) return ""; if (!names.has(id)) names.set(id, `job ${names.size + 1}`); return names.get(id); };
const logFile = () => { const d = readdirSync(runs)[0]; return d && join(runs, d, "night.jsonl"); };
const all = () => { const f = logFile(); return f && existsSync(f) ? readFileSync(f, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l)) : []; };
// The text of a step also says which function it is about, so the name of the step comes from the data.
const stepOf = (e) => (e.type === "step" ? e.data?.step : undefined);
let shown = 0;
function show() {
  const list = all();
  for (const e of list.slice(shown)) {
    if (e.type === "model-fallback" || e.type === "model-skipped" || ["input", "output"].includes(stepOf(e))) continue;
    let text = e.text;
    if (e.type === "step") text = `${job(e.data?.jobId)}: ${stepOf(e)}${e.data?.from && e.data.from !== e.role ? `, handed over by ${e.data.from}` : ""}`;
    else if (e.type === "said") text = `${job(e.data?.jobId)}: ${e.text.slice(e.text.indexOf(": ") + 2)}`;
    for (const [id, name] of names) text = text.replaceAll(`job ${id}`, name).replaceAll(id, name);
    if (e.type === "run-result" && e.text === "HALT") text = "HALT: open findings, a human must look";
    const color = e.type === "finding" ? 33 : /^(resumed|restart)$/.test(e.type) ? "1;32" : 0;
    console.log(`${new Date(e.at).toLocaleTimeString("en-GB")}  ${(e.role ?? "").padEnd(9)} ${e.type.padEnd(10)} ${c(color, text)}`);
  }
  shown = list.length;
  return list;
}
function start() {
  const child = spawn(process.execPath, ["src/cli.ts", "night"], { cwd: repo, env, detached: true, stdio: "ignore" });
  child.over = new Promise((done) => child.on("exit", (code, signal) => done(signal ?? code)));
  let left = false; child.over.then(() => { left = true; }); child.left = () => left;
  return child;
}

banner(36, "START: an unattended run");
let crew = start(), hit;
process.on("SIGINT", () => { try { process.kill(-crew.pid, "SIGKILL"); } catch {} process.exit(1); });
while (!hit) {
  await sleep(150);
  const list = show(), last = list.at(-1);
  if (crew.left()) { console.log("The run stopped too early."); process.exit(1); }
  if (list.some((e) => e.type === "finding") && stepOf(last) === "verify") { await sleep(1500); if (all().length === list.length) hit = last.data.jobId; }
}
process.kill(-crew.pid, "SIGKILL");
banner("41;37", `PLUG PULLED: kill -9 while ${job(hit)} was in the step "verify" (signal: ${await crew.over})`);
for (let i = 5; i; i--) { process.stdout.write(`power is off, ${i} `); await sleep(1000); process.stdout.write("\r"); }
const before = all().length;
banner(36, "START AGAIN: the same command");
crew = start();
while (!crew.left()) { await sleep(150); show(); }
show();
banner(36, "CHECK");
const steps = all().filter((e) => e.type === "step" && e.data?.jobId === hit);
const count = (name, list = steps) => list.filter((e) => stepOf(e) === name).length;
console.log(`${job(hit)}: "fuzz" ran ${count("fuzz")} time, finished before the kill and was kept.`);
console.log(`${job(hit)}: "verify" started ${count("verify")} times, because it was cut off. "record" ran ${count("record")} time.`);
const check = spawnSync(process.execPath, ["src/cli.ts", "verify-log", logFile()], { cwd: repo, encoding: "utf8" });
console.log(`verify-log: ${(check.stdout + check.stderr).trim()}`);
const resumed = all().slice(before).some((e) => e.type === "resumed");
const good = resumed && count("fuzz") === 1 && count("record") === 1 && check.status === 0;
console.log(good ? c("1;32", "\nPASS: it went on from the last saved step.") : c("1;31", "\nNOT AS EXPECTED."));
console.log(`Log: ${logFile()}`);
process.exitCode = good ? 0 : 1;
