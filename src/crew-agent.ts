import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { readJson, saveJson } from "./crew-queue.ts";
import { hasCode } from "./durable-file.ts";
import { executable } from "./executable.ts";

type AgentIdentity = { pid: number; started: string; command: string };

function identity(pid: number): AgentIdentity | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fffffff) return;
  let row: string;
  try {
    row = execFileSync(executable("ps"), ["-ww", "-p", String(pid), "-o", "pgid=,lstart=,comm="], {
      encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 1) return;
    throw error;
  }
  const match = /^(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(\S.*)$/.exec(row);
  if (match && Number(match[1]) === pid) return { pid, started: match[2], command: match[3] };
}

/** Record only a PID obtained directly from spawning the dedicated Tirion process group. */
export function rememberAgent(dir: string, pid: number) {
  const agent = identity(pid);
  // The launcher can be a script (comm may name its interpreter) or may already have exited.
  if (agent) saveJson(dir, "agent.pid", agent);
}

export function killAgentGroup(pid: number) {
  try { process.kill(-pid, "SIGKILL"); }
  catch (error) { if (!hasCode(error, "ESRCH")) throw error; }
}

/** Run under the run lock: a stale PID alone is not authority to kill. */
export function stopLeftoverAgent(dir: string) {
  const path = join(dir, "agent.pid");
  const saved = readJson<AgentIdentity | number | null>(path);
  if (saved === undefined) return;
  const live = saved && typeof saved === "object" ? identity(saved.pid) : undefined;
  if (live && saved && typeof saved === "object" && live.command === saved.command &&
      live.started === saved.started) killAgentGroup(live.pid);
  rmSync(path, { force: true });
}
