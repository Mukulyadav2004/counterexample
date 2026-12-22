import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { hasCode, publishFile } from "./durable-file.ts";
import type { Suspect } from "./run-worker.ts";
import { confirmationRuns, verifyReplay, type ReplayOptions } from "./verify-replay.ts";
import { groupFindings, type Group } from "./verify-source.ts";
import { renderTest } from "./verify-template.ts";

type VerifyOptions = ReplayOptions & { templatePath?: string };
type VerifyResult = { ids: string[]; privateCount: number; unknownCount: number };
type Location = { file: string; function: string; rule: string };

const targets = fileURLToPath(new URL("../targets/", import.meta.url));
const findingFile = /^F-(\d{3,})\.json$/;
// A rule emits one witness per subject. Shrink results are evidence, not identity.
const keyOf = (item: Location) => JSON.stringify([item.file, item.function, item.rule]);

function syncDir(dir: string) {
  const fd = openSync(dir, "r");
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function ensureDir(dir: string) {
  const first = mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (first === undefined) return;
  for (let path = dir; path !== first; path = dirname(path)) syncDir(dirname(path));
  syncDir(dirname(first));
}

function canonical(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    if (!hasCode(error, "ENOENT") || path === dirname(path)) throw error;
    return join(canonical(dirname(path)), basename(path));
  }
}

function privateFolder(runDir: string) {
  const dir = canonical(resolve(process.env.PRIVATE_DIR || join(homedir(), "counterexample-private")));
  const fromRun = relative(canonical(runDir), dir);
  if (!isAbsolute(fromRun) && fromRun !== ".." && !fromRun.startsWith(`..${sep}`)) {
    throw new Error("PRIVATE_DIR must be outside the run folder");
  }
  return dir;
}

function record(id: string, group: Group, options: VerifyOptions) {
  const { file, fn, rule, input, want, got } = group.suspect;
  return { id, verdict: "PROCEED", function: fn, file, rule, input, want, got, runs: confirmationRuns,
    callers: group.callers, alsoAffects: group.alsoAffects, commit: options.config.commit ?? null, private: group.private };
}

function openFindings(dir: string) {
  ensureDir(dir);
  let last = 0;
  const seen = new Set<string>();
  for (const name of readdirSync(dir)) {
    const match = findingFile.exec(name);
    if (!match) continue;
    const stored: Location = JSON.parse(readFileSync(join(dir, name), "utf8"));
    last = Math.max(last, Number(match[1]));
    seen.add(keyOf(stored));
  }
  return (group: Group, options: VerifyOptions, template: string) => {
    const id = `F-${String(last + 1).padStart(3, "0")}`;
    const finding = record(id, group, options);
    const key = keyOf(finding);
    if (seen.has(key)) return;
    const source = renderTest(template, options, dir, id, group.suspect);
    // Publish the test first. The JSON is the commit marker; an orphan test can be replaced on retry.
    publishFile(dir, source, (temp) => renameSync(temp, join(dir, `${id}.test.ts`)));
    syncDir(dir);
    publishFile(dir, `${JSON.stringify(finding, null, 2)}\n`, (temp) => renameSync(temp, join(dir, `${id}.json`)));
    syncDir(dir);
    seen.add(key);
    last++;
    return id;
  };
}

export async function verify(suspects: readonly Suspect[], runFolder: string, options: VerifyOptions): Promise<VerifyResult> {
  const result: VerifyResult = { ids: [], privateCount: 0, unknownCount: 0 };
  const confirmed: Suspect[] = [];
  for (const suspect of suspects) {
    const checked = await verifyReplay(options, suspect);
    if (checked.verdict === "PROCEED") confirmed.push(checked.suspect);
    else if (checked.verdict === "UNKNOWN") result.unknownCount++;
  }
  const groups = groupFindings(options.repoDir, options.config, confirmed);
  if (!groups.length) return result;
  const runDir = resolve(runFolder);
  const privateDir = groups.some((group) => group.private) ? privateFolder(runDir) : undefined;
  const template = readFileSync(options.templatePath ?? resolve(targets, options.config.name, options.config.testTemplate), "utf8");
  const publicWrite = groups.some((group) => !group.private) ? openFindings(join(runDir, "findings")) : undefined;
  const privateWrite = privateDir ? openFindings(privateDir) : undefined;
  for (const group of groups) {
    if (group.private) {
      privateWrite!(group, options, template);
      result.privateCount++;
    } else {
      const id = publicWrite!(group, options, template);
      if (id) result.ids.push(id);
    }
  }
  return result;
}
