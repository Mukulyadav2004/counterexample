import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const V8_DIR = join(ROOT, "coverage", "v8");
const OUT_FILE = join(ROOT, "coverage", "lcov.info");

type V8Range = { startOffset: number; endOffset: number; count: number };

type V8Function = { ranges: V8Range[] };

type V8Script = { url?: string; functions?: V8Function[] };

type V8Coverage = { result?: V8Script[] };

function urlToPath(url: string): string {
  if (url.startsWith("file://")) return decodeURIComponent(url.slice("file://".length));
  return url;
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function offsetToLine(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lineStarts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return hi + 1; // 1-based
}

function mergeCounts(a: Map<number, number>, line: number, count: number): void {
  const prev = a.get(line);
  a.set(line, prev === undefined ? count : Math.max(prev, count));
}

function fileIsUnderSrc(absPath: string): boolean {
  const srcRoot = join(ROOT, "src");
  return absPath === srcRoot || absPath.startsWith(srcRoot + "/");
}

function getV8Files(): string[] {
  return readdirSync(V8_DIR).filter((n) => n.endsWith(".json") || n.endsWith(".txt"));
}

function processScript(script: V8Script, fileLineCounts: Map<string, Map<number, number>>): void {
  const url = script.url;
  if (!url) return;

  const absPath = urlToPath(url);
  if (!fileIsUnderSrc(absPath)) return;

  const text = readFileSync(absPath, "utf8");
  const lineStarts = computeLineStarts(text);
  const perFile = fileLineCounts.get(absPath) ?? new Map<number, number>();

  for (const fn of script.functions ?? []) {
    for (const range of fn.ranges ?? []) {
      const count = range.count ?? 0;
      const start = range.startOffset ?? 0;
      const endExclusive = range.endOffset ?? start;
      if (endExclusive <= start) continue;

      const startLine = offsetToLine(lineStarts, start);
      const endLine = offsetToLine(lineStarts, Math.max(start, endExclusive - 1));
      for (let line = startLine; line <= endLine; line++) mergeCounts(perFile, line, count);
    }
  }

  fileLineCounts.set(absPath, perFile);
}

function processV8File(jsonName: string, fileLineCounts: Map<string, Map<number, number>>): void {
  const raw = readFileSync(join(V8_DIR, jsonName), "utf8");
  const parsed = JSON.parse(raw) as V8Coverage;
  for (const script of parsed.result ?? []) processScript(script, fileLineCounts);
}

function writeLcov(fileLineCounts: Map<string, Map<number, number>>): void {
  const files = [...fileLineCounts.keys()].sort();
  let out = "";

  for (const absPath of files) {
    out += `SF:${absPath}\n`;
    const counts = fileLineCounts.get(absPath) ?? new Map<number, number>();
    const lines = [...counts.keys()].sort((a, b) => a - b);
    for (const line of lines) out += `DA:${line},${counts.get(line) ?? 0}\n`;
    out += "end_of_record\n";
  }

  mkdirSync(join(ROOT, "coverage"), { recursive: true });
  writeFileSync(OUT_FILE, out, "utf8");
}

export function toLcov(): void {
  if (!existsSync(V8_DIR)) throw new Error(`Missing v8 coverage output dir: ${V8_DIR}`);

  const fileLineCounts = new Map<string, Map<number, number>>();
  for (const jsonName of getV8Files()) processV8File(jsonName, fileLineCounts);
  writeLcov(fileLineCounts);
}

toLcov();
