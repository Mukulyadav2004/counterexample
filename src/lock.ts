import { linkSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { hasCode, publishFile } from "./durable-file.ts";

export type LockOwner = { pid: number; startedAt: string };
type LockRecord = LockOwner & { released?: true };
export type RunLock = { owner: LockOwner; tookOver: LockOwner | null; release: () => void };

function readOwner(path: string): LockRecord | null {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
  const record = JSON.parse(contents) as Partial<LockRecord> | null;
  if (!record || typeof record.pid !== "number" || !Number.isSafeInteger(record.pid) ||
      record.pid <= 0 || record.pid > 0x7fffffff || typeof record.startedAt !== "string" ||
      !Number.isFinite(Date.parse(record.startedAt)) || (record.released !== undefined && record.released !== true)) {
    throw new Error(`Invalid run lock record: ${path}`);
  }
  return record as LockRecord;
}

function live(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, "ESRCH")) return false;
    if (hasCode(error, "EPERM")) return true;
    throw error;
  }
}

function claim(dir: string, path: string, owner: LockOwner): boolean {
  try {
    publishFile(dir, `${JSON.stringify(owner)}\n`, (temp) => linkSync(temp, path));
    return true;
  } catch (error) {
    if (hasCode(error, "EEXIST")) return false;
    throw error;
  }
}

function lockHandle(dir: string, path: string, owner: LockOwner, tookOver: LockOwner | null): RunLock {
  const released = `${JSON.stringify({ ...owner, released: true })}\n`;
  let done = false;
  return { owner, tookOver, release() {
    if (done) return;
    publishFile(dir, released, (temp) => renameSync(temp, path));
    done = true;
  } };
}

export function acquireLock(dir: string): RunLock {
  const locks = join(dir, "crew.lock");
  mkdirSync(locks, { recursive: true, mode: 0o700 });
  const owner = { pid: process.pid, startedAt: new Date().toISOString() };
  let previous: LockRecord | null = null;
  // Keep old generations: unlinking a stale shared pathname could delete a rival's new lock.
  for (let generation = 0; ; generation++) {
    const path = join(locks, `${generation}.json`);
    while (true) {
      const current = readOwner(path);
      if (current) {
        previous = current;
        break;
      }
      const tookOver = previous && !previous.released ? previous : null;
      if (tookOver && live(tookOver.pid)) throw new Error(`Run is locked by live PID ${tookOver.pid} (since ${tookOver.startedAt})`);
      if (!claim(locks, path, owner)) continue;
      if (tookOver) console.warn(`Taking over run lock from dead PID ${tookOver.pid}`);
      return lockHandle(locks, path, owner, tookOver);
    }
  }
}
