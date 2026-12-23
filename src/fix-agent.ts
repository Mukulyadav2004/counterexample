import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { env } from "./config.ts";
import { killAgentGroup, rememberAgent } from "./crew-agent.ts";
import { readJson, saveJson } from "./crew-queue.ts";
import { executable } from "./executable.ts";

const timeoutSeconds = 900;
const cooldownMs = 5 * 60_000;
const quotaPauseMs = 30 * 60_000;
const historyFile = "fix-agent-history.json";
type History = { misses: boolean[]; pausedUntil: number };
type Exit = { code: number | null; signal: NodeJS.Signals | null; launchFailed: boolean; timedOut: boolean };

function history(dir: string): History {
  return readJson<History>(join(dir, historyFile)) ?? { misses: [], pausedUntil: 0 };
}

export function fixesPaused(dir: string, now = Date.now()) {
  return history(dir).pausedUntil > now;
}

function recordRun(dir: string, missed: boolean, pauseMs = 0) {
  const state = history(dir);
  state.misses = [...state.misses, missed].slice(-10);
  if (missed && state.misses.filter(Boolean).length >= 5) state.pausedUntil = Date.now() + cooldownMs;
  if (pauseMs) state.pausedUntil = Math.max(state.pausedUntil, Date.now() + pauseMs);
  saveJson(dir, historyFile, state);
}

function missedModel(path: string, exit: Exit) {
  if (exit.launchFailed) return true;
  let result: { model_steps?: number; exit_classification?: string } | null;
  try { result = JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; result = null; }
  if ((result?.model_steps ?? 0) > 0) return false;
  return exit.code === 75 || result?.exit_classification === "connection_lost" ||
    exit.code === 2 || exit.code === 3 || (exit.code === 1 && result?.model_steps === 0);
}

function start(repo: string, prompt: string, logs: string) {
  const childEnv = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(?:GIT_|GH_|GITHUB_|SONAR_)/.test(key))); // the agent gets no repository or Sonar credentials
  childEnv.TIRION_HOME = env("FIXER_TIRION_HOME");
  const args = ["--prompt", prompt, "--cd", repo, "--mode", "build", "--access", "workspace",
    "--prompt-permission-mode", "fail-on-ask", "--format", "result-json", "--timeout", String(timeoutSeconds)];
  const stdout = openSync(join(logs, "stdout.log"), "wx", 0o600);
  try {
    const stderr = openSync(join(logs, "stderr.log"), "wx", 0o600);
    try {
      return spawn(executable("tirion"), args, { cwd: repo, env: childEnv, detached: true, stdio: ["ignore", stdout, stderr] });
    } finally { closeSync(stderr); }
  } finally { closeSync(stdout); }
}

async function wait(child: ChildProcess, dir: string, deadline: number): Promise<Exit> {
  const pid = child.pid;
  const kill = () => { if (pid !== undefined) killAgentGroup(pid); };
  let launchFailed = false;
  let timedOut = false;
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("error", () => { launchFailed = true; });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const timer = setTimeout(() => { timedOut = true; kill(); },
    Math.min(timeoutSeconds * 1_000, Math.max(0, deadline - Date.now())));
  try {
    if (pid !== undefined) rememberAgent(dir, pid);
    return { ...await closed, launchFailed, timedOut };
  } finally {
    clearTimeout(timer);
    kill();
    await closed;
    rmSync(join(dir, "agent.pid"), { force: true });
  }
}

export async function runFixAgent(repo: string, prompt: string, logs: string, dir: string, deadline: number) {
  const exit = await wait(start(repo, prompt, logs), dir, deadline);
  const said = readFileSync(join(logs, "stderr.log"), "utf8").slice(-20_000);
  const missed = missedModel(join(logs, "stdout.log"), exit);
  const quota = exit.code !== 0 && /usage[ _]limit|rate[ _]limit|insufficient_quota|quota exceeded|too many requests/i.test(said);
  recordRun(dir, missed || quota, quota ? quotaPauseMs : 0);
  return { ...exit, refused: exit.code !== 0 && said.includes("cyber_policy"),
    missed: missed || quota || (exit.code !== 0 && /provider (?:stream|request) failed/.test(said)) };
}
