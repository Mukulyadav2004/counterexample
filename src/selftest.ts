import { existsSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { selftestTargets, type SelftestTarget } from "../targets/selftest.ts";
import { loadTarget, type TargetConfig } from "./config.ts";
import { listTargets } from "./manifest.ts";
import { adapterList } from "./rules.ts";
import { startWorker, type WorkerJob } from "./run-worker.ts";

const targetsDir = fileURLToPath(new URL("../targets/", import.meta.url));
const timeoutMs = 20_000;
type Worker = ReturnType<typeof startWorker>;
type Row = { target: string; rule: string; result: string; found: string; missing: string; NEW: string[]; UNKNOWN: string };

async function sweepJobs(repo: string, config: TargetConfig): Promise<WorkerJob[]> {
  return listTargets(repo, config).map(({ file, fn, limits }) => ({ rule: "front-text", file: relative(repo, file), fn, limits }));
}

async function chunkJobs(name: string): Promise<WorkerJob[] | undefined> {
  const adapters = join(targetsDir, name, "adapters.mjs");
  if (!existsSync(adapters)) return;
  return (await adapterList(adapters)).map(({ name: fn, file }) => ({ rule: "chunks", fn, file, adapters }));
}

async function row(worker: Worker, config: TargetConfig, key: "sweep" | "chunks", pending: Promise<WorkerJob[] | undefined>): Promise<Row> {
  const rule = key === "sweep" ? "front-text" : key;
  const expected = config.expected[key];
  const found = new Set<string>();
  const crashes = new Set<string>();
  let unknown = 0;
  let skipped = false;
  let broken = false;
  try {
    const jobs = await pending;
    skipped = jobs === undefined;
    broken = jobs?.length === 0;
    for (const job of jobs ?? []) {
      const result = await worker.run(job, { timeoutMs });
      if (result.status === "UNKNOWN") unknown++;
      else if (result.status === "HALT") {
        if (result.interrupted) unknown++;
        for (const suspect of result.suspects) {
          if (suspect.rule === rule) found.add(suspect.fn);
          else if (suspect.rule === "crash") crashes.add(`${suspect.fn} (crash)`);
        }
      }
    }
  } catch {
    broken = true;
  }
  const missing = expected.filter((fn) => !found.has(fn));
  const extra = [...[...found].filter((fn) => !expected.includes(fn)), ...crashes].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const failed = broken || missing.length > 0 || (config.strict && (extra.length > 0 || unknown > 0));
  return {
    target: config.name, rule, result: failed ? "FAIL" : skipped ? "SKIP (no adapters)" : "PASS",
    found: expected.filter((fn) => found.has(fn)).join(", "), missing: missing.join(", "), NEW: extra,
    UNKNOWN: broken ? "rule check unavailable" : unknown ? `${unknown} job(s) not fully tested` : "",
  };
}

async function checkTarget(target: SelftestTarget): Promise<Row[]> {
  try {
    const config = loadTarget(target.name, targetsDir);
    const repo = await target.repo(config);
    if (!statSync(repo, { throwIfNoEntry: false })?.isDirectory()) throw new Error("local checkout directory is unavailable");
    const worker = startWorker(repo, config);
    try {
      return [await row(worker, config, "sweep", sweepJobs(repo, config)), await row(worker, config, "chunks", chunkJobs(config.name))];
    } finally {
      worker.close();
    }
  } catch (error) {
    return [{ target: target.name, rule: "setup", result: "FAIL", found: "", missing: "", NEW: [],
      UNKNOWN: error instanceof Error ? error.message : "setup failed" }];
  }
}

export async function selftest({ sampleOnly = false } = {}): Promise<boolean> {
  const rows: Row[] = [];
  for (const target of selftestTargets.filter((target) => !sampleOnly || target.bundled)) rows.push(...await checkTarget(target));
  const ok = rows.length > 0 && rows.every(({ result }) => result !== "FAIL");
  console.table(rows.map(({ NEW, ...entry }) => ({ ...entry, NEW: NEW.length || "" })));
  for (const { target, rule, NEW } of rows) {
    for (const name of NEW) console.log(`NEW ${target} ${rule}: ${name}`);
  }
  console.log(ok ? "SELFTEST PASS" : "SELFTEST FAIL");
  return ok;
}

export async function selftestCommand(args = process.argv.slice(2)): Promise<void> {
  if (!await selftest({ sampleOnly: args.includes("--sample-only") })) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await selftestCommand();
