import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hasCode } from "./durable-file.ts";

export type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const escaped: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const shown = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value) ?? "Not recorded";

export const escape = (text: string) => text.replace(/[&<>]/g, (c) => escaped[c])
  .replace(/[\\`*_{}[\]()#+.!|~]/g, String.raw`\$&`).replace(/[\r\n\u2028\u2029]/g, (c) => JSON.stringify(c).slice(1, -1));
export const cell = (value: unknown) => escape(shown(value));
export const bulletList = (lines: string[]) => lines.length ? lines.map((line) => `- ${line}`).join("\n") : "None recorded.";
export const number = (n: number) => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

export function files(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));
  } catch (error) { if (hasCode(error, "ENOENT")) return []; throw error; }
}

// The worker marks values that JSON cannot hold. This turns its records back into something a person can read.
export function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  const { type, entries, name, message, value: inner } = fields(value);
  if (type === "object" && Array.isArray(entries)) return Object.fromEntries(entries.map(([key, item]) => [key, plain(item)]));
  if (type === "undefined") return "undefined";
  if (type === "error") return `${shown(name)}: ${shown(message)}`;
  if (type === "number" || type === "bigint") return inner;
  return value;
}

// One line of code, short enough for a table. The whole value stays in findings/ and drafts/.
export function code(value: unknown, limit = 120) {
  if (value === undefined) return "Not recorded";
  const text = JSON.stringify(value).replaceAll("\u2028", String.raw`\u2028`).replaceAll("\u2029", String.raw`\u2029`);
  const letters = [...text];
  const end = Math.floor(limit / 3);
  const short = letters.length > limit ? `${letters.slice(0, limit - end).join("")} … ${letters.slice(-end).join("")}` : text;
  const fence = "`".repeat(Math.max(0, ...(short.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return `${fence} ${short.replaceAll("|", String.raw`\|`)} ${fence}`;
}

export function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${(ms / 1000).toFixed(1)} s`;
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

type Reasons = Map<string, number>;
const add = (into: Reasons, reason: string, n: number) => into.set(reason, (into.get(reason) ?? 0) + n);
const byCount = (reasons: Reasons) => [...reasons].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, "en"));
const meaning: Record<string, string> = {
  "front-text rule did not apply": "checked for crashes only, because the answer does not come from the end of the text",
  "module load failed": "not run, because the module does not load outside its own program",
};

// Every checked job leaves a record step with the reasons for what it could not check.
function jobReasons(dir: string) {
  const sweep: Reasons = new Map(), deep: Reasons = new Map();
  for (const name of files(join(dir, "steps"))) {
    if (!name.includes("-record-") || !name.endsWith(".json")) continue;
    const reasons = fields(fields(JSON.parse(readFileSync(join(dir, "steps", name), "utf8"))).unknownReasons);
    for (const [reason, n] of Object.entries(reasons)) {
      if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) add(name.startsWith("sweep-") ? sweep : deep, reason, n);
    }
  }
  return { sweep, deep };
}

export function notTested(dir: string, events: { type: string; data: Fields }[]) {
  const { sweep, deep } = jobReasons(dir);
  const recorded = sweep.size + deep.size > 0;
  const other: Reasons = new Map();
  for (const { type, data } of events) {
    if (type !== "not-tested" || (recorded && data.reason === "Job checks were inconclusive")) continue;
    const who = data.findingId ?? data.function ?? data.file;
    add(other, `${who === undefined ? "" : `${cell(who)}: `}${cell(data.reason)}`, 1);
  }
  const explain = (reason: string) => meaning[reason] ?? cell(reason);
  const of = (functions: unknown) => typeof functions === "number" ? ` of ${number(functions)}` : "";
  const total = events.find(({ type }) => type === "start")?.data.functions;
  return bulletList([
    ...byCount(sweep).map(([reason, n]) => `${number(n)}${of(total)} functions: ${explain(reason)}.`),
    ...byCount(deep).map(([reason, n]) => `${plural(n, "longer check")} on a single function: ${explain(reason)}.`),
    ...byCount(other).map(([line, n]) => n === 1 ? line : `${line} (${number(n)} times)`),
  ]);
}

export function comparisons(dir: string, findingId: unknown) {
  let compared: number | undefined;
  for (const name of files(join(dir, "steps"))) {
    if (!name.startsWith(`fix-${String(findingId)}-`) || !name.includes("-prove-")) continue;
    const proof = fields(JSON.parse(readFileSync(join(dir, "steps", name), "utf8")));
    const n = fields(proof.counts).compared;
    if (proof.verdict === "PROCEED" && typeof n === "number") compared = n;
  }
  return compared;
}
