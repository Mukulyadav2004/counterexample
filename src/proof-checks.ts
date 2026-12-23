import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { expandFolders, type TargetConfig } from "./config.ts";
import { changes, git, packageFolder, relocatedTest } from "./fix-checkout.ts";
import { startWorker, type Suspect } from "./run-worker.ts";
import { renderTest } from "./verify-template.ts";
import { TIMING_WANT } from "./rules.ts";

export type Checkout = { base: string; fixed: string; dir: string; config: TargetConfig; adapters: string; deadline: number };
export type Evidence = { baseCommit: string | null; baseSha256: string | null; fixedSha256: string | null };
/** F is a bug, C is a clean-up of SonarQube issues. */
export const findingId = /^[FC]-\d{3,}$/;

function inDirectory(dir: string, file: string) {
  const path = resolve(dir, file);
  const name = relative(dir, path);
  if (!name || isAbsolute(file) || name !== file || name === ".." || name.startsWith(`..${sep}`)) throw new Error("invalid path");
  return path;
}

function digest(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || realpathSync(path) !== path) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function permittedTest(checkout: Checkout, source: string, id: string, entry: string) {
  const { fixed, dir } = checkout;
  const test = join(dirname(source), `counterexample-${id}.test.ts`);
  if (entry !== `?? ${test}` || !digest(join(fixed, test))) return false;
  const original = join(dir, "findings", `${id}.test.ts`);
  return readFileSync(join(fixed, test), "utf8") === relocatedTest(fixed, { source, test }, original);
}

export function inspectPatch(checkout: Checkout, file: string, id: string, evidence: Evidence) {
  const { base, fixed } = checkout;
  if (base === fixed || [base, fixed].some((root) => realpathSync(git(root, "rev-parse", "--show-toplevel").trimEnd()) !== root)) {
    throw new Error("expected separate Git roots");
  }
  const basePath = inDirectory(base, file), fixedPath = inDirectory(fixed, file);
  evidence.baseCommit = git(base, "rev-parse", "HEAD").trimEnd();
  evidence.baseSha256 = digest(basePath);
  evidence.fixedSha256 = digest(fixedPath);
  if (changes(base).length || !evidence.baseSha256) throw new Error("unavailable baseline");
  if (!evidence.fixedSha256) return "Source file was removed or replaced";
  // The fix checkout may already hold earlier merged fixes. Only what this attempt changed is judged here.
  if (changes(fixed).some((entry) => entry.slice(3) !== file && !permittedTest(checkout, file, id, entry))) return "Another file changed";
  if (!git(fixed, "diff", "--name-only", "-z", "HEAD", "--", file)) return "Empty source diff";
}

export function ownTests({ fixed, base, config }: Checkout, file: string) {
  const folder = packageFolder(fixed, config, file);
  const stem = basename(file, extname(file));
  const prefix = relative(fixed, folder);
  return git(base, "ls-files", "-z", "--", ...(prefix ? [prefix] : [])).split("\0").filter((name) => {
    const testStem = basename(name).replace(/\.(test|spec)\.[cm]?[jt]sx?$/, "");
    return testStem !== basename(name) && testStem === stem && pathInPackage(name, prefix);
  });
}

function pathInPackage(file: string, prefix: string) { return !prefix || file.startsWith(`${prefix}${sep}`); }

type Exit = { code: number | null; output: string; broken: boolean };
export function runCheck(repo: string, deadline: number, command: string, args?: string[], env?: Record<string, string>, limitMs = 300_000): Promise<Exit> {
  const timeout = Math.min(limitMs, deadline - Date.now());
  if (timeout <= 0 || !command.trim()) return Promise.resolve({ code: null, output: "", broken: true });
  return new Promise((done) => {
    const child = spawn(command, args ?? [], { cwd: repo, shell: args === undefined, detached: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: tmpdir(),
        CI: "true", NO_COLOR: "1", npm_config_offline: "true", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "", broken = false;
    const end = () => {
      broken = true;
      if (child.pid !== undefined) {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch { /* the process has already closed */ }
      }
    };
    const timer = setTimeout(end, timeout);
    child.on("error", end);
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => {
      output += chunk;
      if (output.length > 1_000_000) end();
    });
    child.on("close", (code, signal) => { clearTimeout(timer); done({ code, output, broken: broken || signal !== null }); });
  });
}

const hook = new URL("./hook.mjs", import.meta.url).href;
const template = `import assert from "node:assert/strict";
import { test } from "node:test";
{{imports}}
test({{title}}, async () => {
{{body}}
});`;

export async function failingOnBase(checkout: Checkout, id: string, suspect: Suspect) {
  if (suspect.want === TIMING_WANT) return "UNKNOWN";
  const { dir, base, config, adapters, deadline } = checkout;
  const temp = mkdtempSync(join(dir, ".proof-test-"));
  try {
    const test = join(temp, `${id}.test.mts`);
    writeFileSync(test, renderTest(template, { repoDir: base, config, adapters, timeoutMs: 0 }, temp, id, suspect));
    const exit = await runCheck(base, deadline, process.execPath, ["--no-warnings", "--experimental-transform-types", "--import", hook, "--test-reporter=tap", test],
      { CX_WORKSPACES: JSON.stringify(expandFolders(base, config.workspaces)) });
    if (exit.broken) return "UNKNOWN";
    if (exit.code === 0) return "HALT";
    // The whitespace can also be a preceding blank line rather than same-line indentation.
    const assertion = /^(?:[^\S\r\n\u2028\u2029]+|[^\S\r\n\u2028\u2029]*[\r\n\u2028\u2029])code: 'ERR_ASSERTION'$/m;
    return exit.code === 1 && new RegExp(`^not ok 1 - ${id}:`, "m").test(exit.output) && assertion.test(exit.output)
      ? "PROCEED" : "UNKNOWN";
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

export async function replayFixed({ fixed, config, adapters, deadline }: Pick<Checkout, "fixed" | "config" | "adapters" | "deadline">, finding: Suspect) {
  const timeoutMs = Math.min(20_000, deadline - Date.now());
  if (timeoutMs <= 0 || finding.want === TIMING_WANT) return "UNKNOWN";
  const worker = startWorker(fixed, config);
  try {
    const { file, fn, input } = finding;
    const reply = await worker.run({ rule: "replay", file, fn, input, adapters }, { timeoutMs });
    if (reply.status !== "PROCEED") return "UNKNOWN";
    if ("value" in reply) return finding.rule === "crash" || equal(reply.value, finding.want) ? "PROCEED" : "HALT";
    if ("error" in reply) return finding.rule === "crash" && !reply.crash ? "UNKNOWN" : "HALT";
    return "UNKNOWN";
  } finally { worker.close(); }
}
