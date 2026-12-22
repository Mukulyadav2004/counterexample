import { createHash } from "node:crypto";
import { closeSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hasCode, writeDurably } from "./durable-file.ts";

const FIRST_PREV = "0".repeat(64);
const LF = 0x0a;

export type LogEvent = { role: string; type: string; text: string; data?: unknown };
export type LogEntry = LogEvent & { seq: number; at: string; data: unknown; prev: string };
export type LogVerification = { ok: true; count: number } | { ok: false; line: number };
type Scan = { ok: true; count: number; prev: string } | { ok: false; line: number };

function hash(line: Buffer | string): string {
  return createHash("sha256").update(line).digest("hex");
}

function matchesPrev(line: Buffer, prev: string): boolean {
  try {
    const value: unknown = JSON.parse(line.toString("utf8"));
    return typeof value === "object" && value !== null && "prev" in value && value.prev === prev;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function scan(bytes: Buffer): Scan {
  let prev = FIRST_PREV;
  let count = 0;
  for (let start = 0; start < bytes.length;) {
    const end = bytes.indexOf(LF, start);
    if (end < 0 || !matchesPrev(bytes.subarray(start, end), prev)) return { ok: false, line: count + 1 };
    const next = end + 1;
    prev = hash(bytes.subarray(start, next));
    count++;
    start = next;
  }
  return { ok: true, count, prev };
}

export function verifyLog(path: string): LogVerification {
  const result = scan(readFileSync(path));
  return result.ok ? { ok: true, count: result.count } : result;
}

export function readLog(dir: string): LogEntry[] {
  const journal = join(dir, "night.jsonl");
  let bytes: Buffer;
  try { bytes = readFileSync(journal); }
  catch (error) { if (hasCode(error, "ENOENT")) return []; throw error; }
  const result = scan(bytes);
  if (!result.ok) throw new Error(`Invalid log at line ${result.line}`);
  if (!result.count) return [];
  return bytes.toString("utf8").slice(0, -1).split("\n").map((line, index) => {
    const entry = JSON.parse(line) as LogEntry;
    if (entry.seq !== index + 1 || typeof entry.at !== "string" || !Number.isFinite(Date.parse(entry.at)) ||
        typeof entry.role !== "string" || typeof entry.type !== "string" || typeof entry.text !== "string") {
      throw new Error(`Invalid log entry at line ${index + 1}`);
    }
    return entry;
  });
}

function recover(path: string) {
  const fd = openSync(path, "a+", 0o600);
  try {
    const bytes = readFileSync(fd);
    const complete = bytes.lastIndexOf(LF) + 1;
    const result = scan(bytes.subarray(0, complete));
    if (!result.ok) throw new Error(`Invalid log at line ${result.line}`);
    const dropped = bytes.length - complete;
    if (dropped > 0) {
      ftruncateSync(fd, complete);
      fsyncSync(fd);
    }
    return { ...result, dropped };
  } finally {
    closeSync(fd);
  }
}

function singleLine(text: string): string {
  return JSON.stringify(text).slice(1, -1).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

/** Open the journal under the run lock; use only one writer per run. */
export function openLog(dir: string): { append: (event: LogEvent) => LogEntry } {
  mkdirSync(dir, { recursive: true });
  const journal = join(dir, "night.jsonl");
  const readable = join(dir, "night.log");
  const { count, prev: lastHash, dropped } = recover(journal);
  let seq = count;
  let prev = lastHash;
  let failed = false;
  function append({ role, type, text, data }: LogEvent): LogEntry {
    if (failed) throw new Error("Reopen the log after a failed write");
    const at = new Date().toISOString().replace(/Z$/, "+00:00");
    const entry = { seq: seq + 1, at, role, type, text, data: data ?? null, prev };
    const line = `${JSON.stringify(entry)}\n`;
    const human = `${at} [${singleLine(role)}/${singleLine(type)}] ${singleLine(text)}\n`;
    failed = true;
    writeDurably(journal, line, "a");
    writeDurably(readable, human, "a");
    seq = entry.seq;
    prev = hash(line);
    failed = false;
    return entry;
  }
  if (dropped > 0) {
    append({ role: "system", type: "log-recovered", text: `Dropped ${dropped} incomplete log bytes`, data: { bytesDropped: dropped } });
  }
  return { append };
}
