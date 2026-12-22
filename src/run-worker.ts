import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expandFolders, type TargetConfig } from "./config.ts";
import { CALL_LIMIT_MS, isRuleInput, isSuspect, timeoutFinding, type Rule, type RuleInput, type TextInput, type TextProbe } from "./rules.ts";

import type { ProofJob } from "./proof-worker.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../", import.meta.url)));

type Unknown = { status: "UNKNOWN"; reason: string };
export type EncodedValue = null | boolean | number | string | EncodedValue[]
  | { type: "undefined" }
  | { type: "bigint" | "number"; value: string }
  | { type: "error"; name: string; message: string; code?: string }
  | { type: "object"; entries: [string, EncodedValue][] }
  | { type: "map"; entries: [EncodedValue, EncodedValue][] }
  | { type: "set"; values: EncodedValue[] };

type Location = { file: string; fn: string };
export type WorkerJob = ProofJob | Location & (
  | { rule?: undefined; input?: unknown }
  | { rule: "front-text"; limits: number[]; probes?: TextProbe[] }
  | { rule: "chunks"; adapters: string }
  | { rule: "crash"; input: TextInput }
  | { rule: "replay"; input: RuleInput; adapters?: string }
);
export type Suspect = Location & { rule: Rule; input: RuleInput; want: EncodedValue; got: EncodedValue };
export type RuleResult = Unknown
  | { status: "PROCEED"; suspects: []; checked: number }
  | { status: "HALT"; suspects: Suspect[]; interrupted?: true };
// For a plain call, PROCEED means an outcome was observed, even if it threw.
export type WorkerResult = RuleResult
  | { status: "PROCEED"; observations: string }
  | { status: "PROCEED"; value: EncodedValue; stream?: import("./rules.ts").StreamPayload }
  | { status: "PROCEED"; error: EncodedValue; crash?: true };

const unknown = (reason: string): Unknown => ({ status: "UNKNOWN", reason });

function parseReply(line: string, rule: WorkerJob["rule"]): WorkerResult | { probe: RuleInput | null } | undefined {
  try {
    const reply = JSON.parse(line);
    if (reply?.status === "UNKNOWN" && typeof reply.reason === "string") return reply;
    if (rule === "proof") return reply?.status === "PROCEED" && typeof reply.observations === "string" ? reply : undefined;
    if (reply?.probe === null || isRuleInput(reply?.probe)) return reply;
    if (rule !== undefined && rule !== "replay") {
      if (reply?.status === "HALT" && Array.isArray(reply.suspects) && reply.suspects.length && reply.suspects.every(isSuspect)) return reply;
      if (reply?.status === "PROCEED" && Array.isArray(reply.suspects) && !reply.suspects.length && Number.isSafeInteger(reply.checked)) return reply;
    } else if (reply?.status === "PROCEED" && Object.hasOwn(reply, "value") !== Object.hasOwn(reply, "error")) {
      return reply;
    }
  } catch {
    // An invalid response makes this child unusable.
  }
}

function spawnWorker(repoDir: string, config: Pick<TargetConfig, "workspaces">) {
  const repo = realpathSync(repoDir);
  const child = spawn(process.execPath, [
    "--permission", `--allow-fs-read=${repo}`, `--allow-fs-read=${ROOT}`,
    "--no-warnings", "--experimental-transform-types", "--stack-size=900",
    "--import", "./src/hook.mjs", "./src/worker.mjs", repo,
  ], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: join(ROOT, "fake-home"), CX_WORKSPACES: JSON.stringify(expandFolders(repo, config.workspaces)) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  return child;
}

type Session = { child: ChildProcessWithoutNullStreams; receive?: (line: string) => void; finish?: (reply: WorkerResult) => void };

export function startWorker(repoDir: string, config: Pick<TargetConfig, "workspaces">) {
  let session: Session | undefined;
  let closed = false;
  let queue = Promise.resolve();

  function drop(active: Session, reason: string | RuleResult) {
    if (session === active) session = undefined;
    active.child.kill("SIGKILL");
    active.finish?.(typeof reason === "string" ? unknown(reason) : reason);
  }

  function open(): Session {
    const child = spawnWorker(repoDir, config);
    const active: Session = { child };
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (active.receive) active.receive(line);
      else drop(active, "unexpected worker response");
    });
    child.once("error", () => drop(active, "worker failed to start"));
    child.stdin.on("error", () => drop(active, "worker input closed"));
    child.stdout.on("error", () => drop(active, "worker output failed"));
    lines.once("close", () => drop(active, "worker output closed"));
    return active;
  }

  function send(job: WorkerJob, timeoutMs: number): Promise<WorkerResult> | WorkerResult {
    if (closed) return unknown("worker is closed");
    let line: string, active: Session;
    try { line = `${JSON.stringify(job)}\n`; }
    catch { return unknown("could not encode job"); }
    try { active = session ??= open(); }
    catch { return unknown("worker failed to start"); }
    return new Promise((done) => {
      const timer = setTimeout(() => drop(active, "timeout"), timeoutMs);
      let probeTimer: ReturnType<typeof setTimeout> | undefined;
      active.finish = (reply) => {
        clearTimeout(timer);
        clearTimeout(probeTimer);
        active.finish = active.receive = undefined;
        done(reply);
      };
      active.receive = (response) => {
        const reply = parseReply(response, job.rule);
        if (!reply) return drop(active, "invalid worker response");
        if (!("probe" in reply)) return active.finish?.(reply);
        const input = reply.probe;
        clearTimeout(probeTimer);
        probeTimer = input === null ? undefined : setTimeout(() => {
          drop(active, job.rule === "replay" ? "timeout" :
            { status: "HALT", suspects: [timeoutFinding(job, input)], interrupted: true });
        }, CALL_LIMIT_MS);
      };
      active.child.stdin.write(line);
    });
  }

  return {
    // Keep one request in flight so lines cannot be assigned to the wrong job.
    run(job: WorkerJob, { timeoutMs }: { timeoutMs: number }): Promise<WorkerResult> {
      const result = queue.then(() => send(job, timeoutMs));
      queue = result.then(() => {}, () => {});
      return result;
    },
    close(): void {
      closed = true;
      if (session) drop(session, "worker is closed");
    },
  };
}
