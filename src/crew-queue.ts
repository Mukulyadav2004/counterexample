import { closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "@future-agi/omega-core";
import { hasCode, publishFile, writeDurably } from "./durable-file.ts";

const order = ["fix", "commit", "sweep", "sonar", "replay", "deep"] as const;
export type JobKind = typeof order[number];
export type Job = { id: string; kind: JobKind; attempt?: number; payload?: JsonObject;
  findingId?: string; counterexample?: JsonValue; publication?: JsonObject };

type Finish = { action: "finish"; id: string; failed?: true; retry?: Job; needsHuman?: string; findings?: string[]; closes?: string[] };
type Entry = { action: "add"; jobs: Job[] } | { action: "start"; id: string } | Finish;

export function readJson<T>(path: string): T | undefined {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; }
  catch (error) { if (!hasCode(error, "ENOENT")) throw error; }
}

export function saveJson(dir: string, name: string, value: unknown) {
  publishFile(dir, `${JSON.stringify(value)}\n`, (temp) => renameSync(temp, join(dir, name)));
}

function readEntries(path: string): Entry[] {
  const fd = openSync(path, "a+", 0o600);
  try {
    const bytes = readFileSync(fd);
    const end = bytes.lastIndexOf(10) + 1;
    if (end < bytes.length) {
      ftruncateSync(fd, end);
      fsyncSync(fd);
    }
    return bytes.subarray(0, end).toString("utf8").trimEnd().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } finally { closeSync(fd); }
}

function validJob(job: Job) {
  return /^[a-zA-Z0-9_-]+$/.test(job.id) && order.includes(job.kind) &&
    (job.attempt === undefined || Number.isSafeInteger(job.attempt) && job.attempt >= 1 && job.attempt <= 3) &&
    (job.findingId === undefined || /^[a-zA-Z0-9_-]+$/.test(job.findingId)) && job.payload?.private !== true;
}

export function openQueue(dir: string) {
  const path = join(dir, "jobs.jsonl");
  const seen = new Set<string>();
  const pending = new Map<string, Job>();
  const findings = new Set<string>();
  const needsHuman = new Set<string>();
  const closed = new Set<string>();
  let done = 0;
  let hasSweep = false;
  let rounds = 0;
  let active: Job | undefined;

  function insert(job: Job) {
    if (!validJob(job) || seen.has(job.id)) throw new Error("Invalid or duplicate queued job");
    seen.add(job.id);
    if (job.kind !== "fix" || !job.findingId || !closed.has(job.findingId)) pending.set(job.id, job);
    hasSweep ||= job.kind === "sweep";
    if (job.kind === "sonar") rounds++;
  }

  function apply(entry: Entry) {
    if (entry.action === "add") { entry.jobs.forEach(insert); return; }
    if (entry.action === "start" && !active) {
      active = pending.get(entry.id);
      if (active) { pending.delete(entry.id); return; }
    }
    if (entry.action !== "finish" || active?.id !== entry.id) throw new Error("Inconsistent job queue");
    for (const id of entry.closes ?? []) closed.add(id);
    if (entry.closes?.length) {
      for (const [id, job] of pending) if (job.kind === "fix" && job.findingId && closed.has(job.findingId)) pending.delete(id);
    }
    if (entry.retry) insert(entry.retry);
    if (entry.needsHuman) needsHuman.add(entry.needsHuman);
    for (const id of entry.findings ?? []) findings.add(id);
    active = undefined;
    done++;
  }

  function append(entry: Entry) {
    writeDurably(path, `${JSON.stringify(entry)}\n`, "a");
    apply(entry);
  }

  readEntries(path).forEach(apply);
  function add(jobs: Job[]) {
    const fresh = [...new Map(jobs.filter((job) => !seen.has(job.id)).map((job) => [job.id, job])).values()];
    if (!fresh.every(validJob)) throw new Error("Invalid queued job");
    if (fresh.length) append({ action: "add", jobs: fresh });
  }
  function startNext(eligible: (job: Job) => boolean = () => true) {
    if (active) return active;
    const job = order.map((kind) => [...pending.values()].find((item) => item.kind === kind && eligible(item))).find(Boolean);
    if (job) append({ action: "start", id: job.id });
    return job;
  }
  const waiting = (match: (job: Job) => boolean) => [...pending.values()].filter(match).length;
  return { add, startNext, waiting, finish: (entry: Omit<Finish, "action">) => append({ ...entry, action: "finish" }),
    get active() { return active; }, get pending() { return pending.size; }, get done() { return done; },
    get hasSweep() { return hasSweep; }, get rounds() { return rounds; }, findings, needsHuman };
}
