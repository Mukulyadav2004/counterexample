import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { hasCode, publishFile } from "./durable-file.ts";
import { askLocal, type ModelOptions } from "./local-model.ts";
import { readLog, type LogEntry } from "./log.ts";
import type { Verdict } from "./verify-replay.ts";

const FALLBACK = "Review the recorded outcomes and follow-up sections below.";
const safeId = /^[a-zA-Z0-9_-]+$/;
type Fields = Record<string, unknown>;
type Finding = Fields & { id: string; function: string; file: string; rule: string; callers?: number };
type Event = LogEntry & { data: Fields };
const fields = (value: unknown): Fields => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const verdict = (value: unknown): value is Verdict => value === "PROCEED" || value === "HALT" || value === "UNKNOWN";

function latest(events: Event[], match: (event: Event) => boolean) {
  for (let i = events.length - 1; i >= 0; i--) if (match(events[i])) return events[i];
}
const shown = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value) ?? "Not recorded";
const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!))
  .replace(/[\\`*_{}[\]()#+.!|~]/g, "\\$&").replace(/[\r\n\u2028\u2029]/g, (c) => JSON.stringify(c).slice(1, -1));
const cell = (value: unknown) => escape(shown(value));
const exact = (value: unknown) => escape(JSON.stringify(value) ?? "Not recorded");
const bulletList = (lines: string[]) => lines.length ? lines.map((line) => `- ${line}`).join("\n") : "None recorded.";

function files(dir: string) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name).sort(); }
  catch (error) { if (hasCode(error, "ENOENT")) return []; throw error; }
}

function readFindings(dir: string) {
  const visible: Finding[] = [];
  const privateIds = new Set<string>();
  for (const name of files(dir).filter((file) => file.endsWith(".json"))) {
    const data = fields(JSON.parse(readFileSync(join(dir, name), "utf8")));
    const id = name.slice(0, -5);
    if (data.private === true) {
      privateIds.add(id);
      if (typeof data.id === "string") privateIds.add(data.id);
      continue;
    }
    if (!safeId.test(id) || data.id !== id || typeof data.function !== "string" || typeof data.file !== "string" ||
        typeof data.rule !== "string") throw new Error("Invalid public finding record");
    visible.push({ ...data, id, function: data.function, file: data.file, rule: data.rule,
      callers: typeof data.callers === "number" && Number.isSafeInteger(data.callers) && data.callers >= 0 ? data.callers : undefined });
  }
  return { visible, privateIds };
}

function facts(log: LogEntry[]) {
  let gap = 0;
  for (let i = 1; i < log.length; i++) gap = Math.max(gap, Date.parse(log[i].at) - Date.parse(log[i - 1].at));
  const restarts = log.filter(({ role, type }) => role === "crew" && (type === "restart" || type === "resumed")).length;
  return [`- Start: ${log[0]?.at ?? "Not recorded"}`, `- End: ${log.at(-1)?.at ?? "Not recorded"}`,
    `- Longest gap between log lines: ${log.length > 1 ? `${gap} ms` : "Not available"}`, `- Restarts: ${restarts}`].join("\n");
}

function fixLink(value: unknown) {
  if (typeof value !== "string") return "Link not recorded";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !/[<>\s]/.test(url.href)) return `<${url.href}>`;
  } catch { /* Not a URL. */ }
  return "Link not recorded";
}

function findingsTable(visible: Finding[], events: Event[]) {
  const lines = visible.map((f) => {
    const event = latest(events, ({ type, data }) => data.findingId === f.id &&
      (type === "fix-merged" || type === "fix-rejected" || type === "needs-human" || type === "closed"));
    const status = event?.type ?? f.status ?? (verdict(f.verdict) ? f.verdict : "UNKNOWN");
    return `| ${cell(f.function)} | ${cell(f.rule)} | ${exact(f.input)} | ${exact(f.want)} | ${exact(f.got)} | ${cell(f.callers)} | ${cell(status)} |`;
  });
  return ["| Function | Rule | Smallest input | Want | Got | Callers | Status |", "| --- | --- | --- | --- | --- | ---: | --- |", ...lines].join("\n");
}

function summaryText(text: string | undefined) {
  const answer = text?.trim() ?? "";
  if (answer.length > 600 || !/^[\p{L} ,;'.!?-]+$/u.test(answer)) return FALLBACK;
  const sentences = answer.split(/[.!?]/);
  if (sentences.length !== 3 || sentences[2] !== "" || sentences.slice(0, 2).some((sentence) => !/^ *\p{Lu}/u.test(sentence)) ||
      /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|first|second|third|dozen|single|double|twice|once)\b/i.test(answer)) return FALLBACK;
  return answer;
}

function section(title: string, body: string) { return `## ${title}\n\n${body}`; }

function render(log: LogEntry[], visible: Finding[], events: Event[], summary: string) {
  const result = latest(events, ({ type }) => type === "run-result")?.data.verdict;
  const byType = (type: string, format: (data: Fields) => string) => bulletList(events.filter((e) => e.type === type).map(({ data }) => format(data)));
  const who = (data: Fields) => cell(data.findingId ?? data.function ?? data.file ?? "Subject not recorded");
  const human = new Map(events.filter(({ type }) => type === "needs-human").map(({ data }) => [data.findingId, data.reason]));
  for (const f of visible) if (f.status === "needs_human" && !human.has(f.id)) human.set(f.id, undefined);
  const count = (type: string) => new Set(events.filter((e) => e.type === type).map(({ data }) => data.findingId)).size;
  const merged = new Set(events.filter((e) => e.type === "fix-merged").map(({ data }) => data.findingId));
  const closed = new Set(events.filter((e) => e.type === "closed" && !merged.has(e.data.findingId)).map(({ data }) => data.findingId)).size;
  return ["# Morning report", `**Result: ${verdict(result) ? result : "UNKNOWN"}**`,
    `Confirmed findings: ${visible.length}. Fixed, proven and merged: ${merged.size}. Closed by one of those fixes: ${closed}. Need a human: ${count("needs-human")}.`,
    summary,
    section("Findings", findingsTable(visible, events)),
    section("Merged fixes", byType("fix-merged", (data) => `${who(data)}: ${fixLink(data.url)}`)),
    section("Rejected fixes", byType("fix-rejected", (data) => `${who(data)}: counterexample ${exact(data.counterexample)}`)),
    section("Needs a human", bulletList([...human].map(([id, reason]) => `${cell(id)}: ${cell(reason)}`))),
    section("Not tested and why", byType("not-tested", (data) => `${who(data)}: ${cell(data.reason)}`)),
    section("Run facts", facts(log)), ""].join("\n\n");
}

function replaceFile(path: string, text: string) {
  publishFile(dirname(path), text, (temp) => renameSync(temp, path));
}

function failingTest(dir: string, id: string) {
  for (const name of [`${id}.test.ts`, `${id}.test.mts`, `${id}.test.js`, `${id}.test.mjs`]) {
    const path = join(dir, name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) return readFileSync(path, "utf8");
  }
}

function fenced(text: string, language: string) {
  const fence = "`".repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
}

function draft(f: Finding, test: string | undefined) {
  const line = typeof f.line === "number" && Number.isSafeInteger(f.line) && f.line > 0 ? `:${f.line}` : " (line not recorded)";
  return [`# ${cell(f.function)} violates ${cell(f.rule)}`,
    section("What happens", `${cell(f.function)} in ${cell(f.file)} produces a different outcome for the recorded input.`),
    section("Smallest reproduction", f.input === undefined ? "Not recorded." : fenced(JSON.stringify(f.input, null, 2), "json")),
    section("Expected", exact(f.want)), section("Actual", exact(f.got)), section("Suspected line", `${cell(f.file)}${line}`),
    section("Failing test", test === undefined ? "No failing test artifact was recorded." : fenced(test, "typescript")), ""].join("\n\n");
}

export async function writeReport(dir: string, options: ModelOptions = {}) {
  const log = readLog(dir);
  const findingsDir = join(dir, "findings");
  const { visible, privateIds } = readFindings(findingsDir);
  const events = log.map((entry) => ({ ...entry, data: fields(entry.data) })).filter(({ data }) =>
    data.private !== true && !(typeof data.findingId === "string" && privateIds.has(data.findingId)));
  const result = latest(events, ({ type }) => type === "run-result")?.data.verdict;
  const prompt = `Write exactly two short plain-text sentences introducing a software test report. No numbers, links, names, or claims beyond the supplied facts. Run result: ${verdict(result) ? result : "UNKNOWN"}. Public findings ${visible.length ? "are" : "are not"} recorded. Refer readers to the recorded evidence.`;
  const summary = summaryText(await askLocal(prompt, 96, options));
  const draftsDir = join(dir, "drafts");
  if (visible.length) mkdirSync(draftsDir, { recursive: true, mode: 0o700 });
  for (const f of visible) replaceFile(join(draftsDir, `${f.id}.md`), draft(f, failingTest(findingsDir, f.id)));
  replaceFile(join(dir, "MORNING.md"), render(log, visible, events, summary));
}
